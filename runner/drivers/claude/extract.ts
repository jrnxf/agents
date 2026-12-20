// The Claude Code CLI of a compiled runner (runner issue 07, item 2). The
// SDK cannot find its CLI inside a compiled binary, and a child process
// cannot read `$bunfs`, so the runner writes the CLI to a real file.
//
// `scripts/build-runner.ts` embeds the CLI zstd-compressed, as the vendor
// ships it (`claude.zst` in the SDK's `manifest.zst.json`): 125 MiB, not
// 366 MiB. The build also sets the SHA-256 and the size of the plain CLI. A start
// decompresses only when the folder of that hash has no good copy.
//
// The safety rules are those of the SDK's `extractFromBunfs`: folders 0700,
// no folder that another uid owns or that is a symlink, a write to a random
// temp name with `wx`, then a rename, and a file of mode 0755. The SDK
// compares a copy byte for byte with its embed. The runner compares the
// SHA-256 of the copy with the hash of the build instead, because a byte
// check needs the plain CLI, which only a decompress of 0.9s gives. Both
// hashes come from inside the runner binary, and a writer cannot make
// other bytes with the same SHA-256, so the check proves the same.
import { createHash, randomBytes } from "node:crypto"
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeSync,
} from "node:fs"
import { join } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { createZstdDecompress } from "node:zlib"

/** The prefix of each extract folder of the runner. */
const prefix = "agents-runner-cli-"

export type EmbeddedCli = {
  /** The zstd-compressed CLI. */
  blob: Blob
  /** The SHA-256 of the plain CLI, in hex. */
  sha256: string
  /** The size of the plain CLI, in bytes. */
  size: number
}

/**
 * The base folder of the SDK: `CLAUDE_CODE_TMPDIR`, or `/tmp` on macOS (not
 * `$TMPDIR`), then `claude-agent-sdk-<uid>`.
 */
export function sdkTempBase(): string {
  // An empty value counts as unset, or the folder is relative to the cwd.
  const set = process.env.CLAUDE_CODE_TMPDIR
  const tmp = set === undefined || set === "" ? "/tmp" : set
  return join(tmp, `claude-agent-sdk-${process.getuid?.() ?? 0}`)
}

/**
 * Makes `folder` 0700, or throws when it is a symlink, not a folder, or a
 * folder of another uid.
 */
function ownFolder(folder: string) {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const stat = lstatSync(folder)
  if (!stat.isDirectory()) {
    throw new Error(`${folder} is a symlink or not a folder. It stays unused.`)
  }
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error(`${folder} is owned by uid ${stat.uid}, not ${uid}.`)
  }
  if ((stat.mode & 0o777) !== 0o700) chmodSync(folder, 0o700)
}

/**
 * True when `file` is a plain file with one link, the size and the SHA-256
 * of the CLI. The open does not follow a symlink, and a FIFO does not block.
 */
function isGoodCopy(file: string, cli: EmbeddedCli): boolean {
  let fd: number | undefined
  try {
    fd = openSync(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== cli.size) {
      return false
    }
    const hash = createHash("sha256")
    const chunk = Buffer.allocUnsafe(1 << 20)
    let offset = 0
    while (offset < cli.size) {
      const read = readSync(fd, chunk, 0, chunk.length, offset)
      if (read <= 0) return false
      hash.update(chunk.subarray(0, read))
      offset += read
    }
    return hash.digest("hex") === cli.sha256
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** Decompresses the CLI into `file`, which must not exist. */
async function writeCopy(file: string, cli: EmbeddedCli) {
  const fd = openSync(file, "wx", 0o700)
  try {
    const hash = createHash("sha256")
    let size = 0
    await pipeline(
      Readable.fromWeb(cli.blob.stream()),
      createZstdDecompress(),
      async (source: AsyncIterable<Buffer>) => {
        for await (const chunk of source) {
          hash.update(chunk)
          let done = 0
          while (done < chunk.length) {
            done += writeSync(fd, chunk, done)
          }
          size += chunk.length
        }
      },
    )
    if (size !== cli.size || hash.digest("hex") !== cli.sha256) {
      throw new Error("The embedded CLI does not match the hash of the build.")
    }
    // Through the fd, so a swap of the name cannot move the mode change.
    fchmodSync(fd, 0o755)
  } finally {
    closeSync(fd)
  }
}

/**
 * Removes each `agents-runner-cli-*` folder of `base` but `keep`. It skips a
 * symlink and a folder of another uid. The SDK's own `claude-agent-sdk-*`
 * folders stay: another SDK app of this user spawns its CLI from one, by a
 * path that it read at its start.
 */
export function removeOldCopies(base: string, keep: string): string[] {
  const uid = process.getuid?.()
  const removed: string[] = []
  for (const name of readdirSync(base)) {
    if (!name.startsWith(prefix) || name === keep) continue
    const folder = join(base, name)
    try {
      const stat = lstatSync(folder)
      if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid)) {
        continue
      }
      rmSync(folder, { recursive: true, force: true })
      removed.push(name)
    } catch (error) {
      console.error(`The old CLI ${folder} could not be removed.`, error)
    }
  }
  return removed
}

/**
 * Gives back the path of a real copy of the CLI under `base`, and removes
 * the copies of other CLI versions unless `clean` is false.
 */
export async function extractCli(
  cli: EmbeddedCli,
  {
    base = sdkTempBase(),
    clean = true,
  }: { base?: string; clean?: boolean } = {},
): Promise<{ path: string; wrote: boolean; removed: string[] }> {
  ownFolder(base)
  const name = `${prefix}${cli.sha256.slice(0, 16)}`
  const folder = join(base, name)
  ownFolder(folder)
  const path = join(folder, "claude")
  let wrote = false
  if (!isGoodCopy(path, cli)) {
    const temp = join(
      folder,
      `claude.tmp.${process.pid}.${randomBytes(8).toString("hex")}`,
    )
    try {
      await writeCopy(temp, cli)
      renameSync(temp, path)
      wrote = true
    } finally {
      if (!wrote) {
        try {
          unlinkSync(temp)
        } catch {
          // The temp file was not made.
        }
      }
    }
  }
  return { path, wrote, removed: clean ? removeOldCopies(base, name) : [] }
}
