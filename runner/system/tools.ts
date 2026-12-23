// The paths of the programs that the runner itself runs, outside the
// sandbox of an agent. Bun finds a bare program name in the `PATH` that the
// runner started with, or in the `PATH` of `env` when a call passes one
// (measured with Bun 1.4.3). The runner puts the `PATH` of the owner's login
// shell in its environment (`runner/main.ts`), and a start from a terminal
// keeps the `PATH` of that terminal. Such a `PATH` can name a folder that an
// agent can write, such as a relative entry or a folder of a checkout. So a
// `ps` that an agent put there would run as the runner, with no sandbox.
//
// A program that comes with the system runs from `SYSTEM_PATH` only. A
// program that the owner installs, such as git or gh, runs from the safe
// entries of the `PATH` (`safePath`): the owner may need a newer git than
// the one of the system, as for a repository in the reftable format.
import { statSync } from "node:fs"
import { isAbsolute, join } from "node:path"

/** The folders of the programs that come with macOS and Linux. */
export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

const found = new Map<string, string>()

/**
 * The absolute path of a program that comes with the system, found in
 * `SYSTEM_PATH` only. When it is not there, a path in /usr/bin that does not
 * exist, so a start fails as for a missing program.
 */
export function systemTool(name: string): string {
  const known = found.get(name)
  if (known !== undefined) return known
  const path = Bun.which(name, { PATH: SYSTEM_PATH })
  if (path === null) return join("/usr/bin", name)
  found.set(name, path)
  return path
}

/**
 * The entries of `path` that are absolute folders, owned by root or by the
 * runner user, that others cannot write. A relative entry names a folder of
 * the current folder, which can be a checkout of a thread. The group may
 * write: Homebrew makes `/opt/homebrew/bin` writable by the group `admin`.
 */
export function safePath(path = process.env.PATH): string {
  const uid = process.getuid?.()
  return (path ?? "")
    .split(":")
    .filter((entry) => {
      if (!isAbsolute(entry)) return false
      try {
        const info = statSync(entry)
        return (
          info.isDirectory() &&
          (info.mode & 0o002) === 0 &&
          (info.uid === 0 || info.uid === uid)
        )
      } catch {
        return false
      }
    })
    .join(":")
}

/**
 * The absolute path of a program that the owner installs, such as git, gh
 * or an agent: the first one in the safe entries of `path`, else the one of
 * the system, else null. It looks again at each call, as the owner can
 * install it while the runner runs. A name with a `/` is a path already, and
 * stays as it is.
 */
export function findOwnerTool(
  name: string,
  path = process.env.PATH,
): string | null {
  if (name.includes("/")) return name
  return (
    Bun.which(name, { PATH: safePath(path) }) ??
    Bun.which(name, { PATH: SYSTEM_PATH })
  )
}

/**
 * `findOwnerTool`, with a path in /usr/bin that does not exist when it finds
 * none, so a start fails as for a missing program.
 */
export function ownerTool(name: string): string {
  return findOwnerTool(name) ?? join("/usr/bin", name)
}
