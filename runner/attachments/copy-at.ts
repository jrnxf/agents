// A copy into an open folder, by name (runner issue 20, item 2). Node and
// Bun take only a path, and a path can run through a link that the agent
// put there after the runner checked it. A call here takes the descriptor
// of the folder that the runner checked, so the copy lands in that folder,
// wherever the agent moves it, and never through a link.
//
// - macOS: `fclonefileat`, a clone on APFS, as `copyFile` with FICLONE
//   made. It never replaces an entry: a link at the name fails with EEXIST.
// - Linux: `openat` with `O_CREAT | O_EXCL | O_NOFOLLOW`, then a plain copy
//   of the bytes. Linux passes the mode of a variadic call in a register on
//   x86-64 and arm64, so the call takes it as a fourth argument. Apple
//   arm64 passes it on the stack, so macOS takes no `openat`.
// - Each other platform, or a C library that does not load: no copy.
import { dlopen, FFIType } from "bun:ffi"
import { closeSync, constants, writeSync } from "node:fs"
import { open } from "node:fs/promises"

/** What a copy did: made the file, or made nothing. */
export type CopyResult = "copied" | "failed"

/**
 * Copies the file at `source` (a file of the runner) to `name` in the open
 * folder `folder`. It never replaces an entry and never follows a link.
 * "failed" when an entry is at the name or the folder is gone. It throws
 * on another fault of the write.
 */
export type CopyAt = (
  source: string,
  folder: number,
  name: string,
) => Promise<CopyResult>

// The same value on Linux x86-64 and arm64. `fs.constants` has no O_CLOEXEC.
const LINUX_O_CLOEXEC = 0o2000000

/** A C string: the bytes of the name and a NUL. */
function cString(text: string): Buffer {
  return Buffer.from(`${text}\0`, "utf8")
}

function macCopy(): CopyAt {
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    fclonefileat: {
      args: [FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
  })
  return async (source, folder, name) => {
    const from = await open(source, constants.O_RDONLY)
    try {
      const status = symbols.fclonefileat(from.fd, folder, cString(name), 0)
      return status === 0 ? "copied" : "failed"
    } finally {
      await from.close()
    }
  }
}

function linuxCopy(): CopyAt {
  const { symbols } = dlopen("libc.so.6", {
    openat: {
      args: [FFIType.i32, FFIType.ptr, FFIType.i32, FFIType.u32],
      returns: FFIType.i32,
    },
    unlinkat: {
      args: [FFIType.i32, FFIType.ptr, FFIType.i32],
      returns: FFIType.i32,
    },
  })
  const flags =
    constants.O_WRONLY |
    constants.O_CREAT |
    constants.O_EXCL |
    constants.O_NOFOLLOW |
    LINUX_O_CLOEXEC
  return async (source, folder, name) => {
    const to = symbols.openat(folder, cString(name), flags, 0o600)
    if (to < 0) return "failed"
    try {
      for await (const chunk of Bun.file(source).stream()) {
        let done = 0
        while (done < chunk.byteLength) {
          done += writeSync(to, chunk, done, chunk.byteLength - done)
        }
      }
      return "copied"
    } catch (error) {
      // A copy cut short would stand as the agent's copy at the next
      // message. The name is in the folder that the runner opened.
      symbols.unlinkat(folder, cString(name), 0)
      throw error
    } finally {
      closeSync(to)
    }
  }
}

let made: CopyAt | null | undefined

/** The copy of this platform, or null where no safe call exists. */
export function copyAt(): CopyAt | null {
  if (made !== undefined) return made
  try {
    if (process.platform === "darwin") made = macCopy()
    else if (process.platform === "linux") made = linuxCopy()
    else made = null
  } catch {
    // A C library that does not load: no copy, never a copy by path.
    made = null
  }
  return made
}
