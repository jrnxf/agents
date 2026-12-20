// The extract of the embedded CLI, with a tiny fake CLI in a temp folder.
// The bugs: a start runs a CLI that another writer put in the folder, and
// the clean-up of old versions removes the copy in use, or a folder that a
// symlink points to.
import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

import { extractCli, type EmbeddedCli } from "./extract"

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-extract-"))
  folders.push(folder)
  return folder
}

async function fakeCli(text: string): Promise<EmbeddedCli> {
  const plain = Buffer.from(text)
  return {
    blob: new Blob([await Bun.zstdCompress(plain)]),
    sha256: createHash("sha256").update(plain).digest("hex"),
    size: plain.length,
  }
}

test("a copy with other bytes is replaced, and a good copy is kept", async () => {
  const base = join(tempFolder(), "claude-agent-sdk-test")
  const cli = await fakeCli("#!/bin/sh\necho the real cli\n")

  const first = await extractCli(cli, { base })
  expect(first.wrote).toBe(true)
  expect(readFileSync(first.path, "utf8")).toBe(
    "#!/bin/sh\necho the real cli\n",
  )
  expect(lstatSync(first.path).mode & 0o777).toBe(0o755)
  expect(lstatSync(join(first.path, "..")).mode & 0o777).toBe(0o700)
  expect(lstatSync(base).mode & 0o777).toBe(0o700)

  expect((await extractCli(cli, { base })).wrote).toBe(false)

  // The same size, other bytes: a planted CLI.
  writeFileSync(first.path, "#!/bin/sh\necho the evil cli\n")
  const again = await extractCli(cli, { base })
  expect(again.wrote).toBe(true)
  expect(readFileSync(again.path, "utf8")).toBe(
    "#!/bin/sh\necho the real cli\n",
  )
})

test("a symlink in place of the hash folder is refused", async () => {
  const root = tempFolder()
  const base = join(root, "claude-agent-sdk-test")
  const cli = await fakeCli("cli")
  const elsewhere = join(root, "elsewhere")
  mkdirSync(elsewhere)
  mkdirSync(base, { mode: 0o700 })
  const name = `agents-runner-cli-${cli.sha256.slice(0, 16)}`
  symlinkSync(elsewhere, join(base, name))

  await expect(extractCli(cli, { base })).rejects.toThrow("symlink")
  expect(existsSync(join(elsewhere, "claude"))).toBe(false)
})

test("the clean-up removes only old runner copies, never a symlink or the SDK's own", async () => {
  const root = tempFolder()
  const base = join(root, "claude-agent-sdk-test")
  const old = await extractCli(await fakeCli("old cli"), { base })
  const cli = await fakeCli("new cli")
  // A symlink with the runner's prefix, to a folder that must stay.
  const target = join(root, "target")
  mkdirSync(target)
  writeFileSync(join(target, "keep"), "")
  symlinkSync(target, join(base, "agents-runner-cli-0000000000000000"))
  // A folder of the SDK's own extract, which another SDK app may use.
  mkdirSync(join(base, "claude-agent-sdk-1111111111111111"))

  const now = await extractCli(cli, { base })

  expect(now.removed).toEqual([basename(dirname(old.path))])
  expect(existsSync(old.path)).toBe(false)
  expect(readFileSync(now.path, "utf8")).toBe("new cli")
  expect(existsSync(join(target, "keep"))).toBe(true)
  expect(
    lstatSync(
      join(base, "agents-runner-cli-0000000000000000"),
    ).isSymbolicLink(),
  ).toBe(true)
  expect(existsSync(join(base, "claude-agent-sdk-1111111111111111"))).toBe(true)
})

// Bug: a restore that removes old copies removes the CLI of a second
// runner, and the two runners then remove each other's copy at each query.
test("a restore of the CLI removes no other copy", async () => {
  const base = join(tempFolder(), "claude-agent-sdk-test")
  const old = await extractCli(await fakeCli("old cli"), { base })
  const now = await extractCli(await fakeCli("new cli"), { base, clean: false })
  expect(now.removed).toEqual([])
  expect(existsSync(old.path)).toBe(true)
})
