// The paths of the programs that the runner itself runs, outside the
// sandbox of an agent. Bun finds a bare program name in the `PATH` that the
// runner started with, or in the `PATH` of `env` when a call passes one
// (measured with Bun 1.4.3). The runner puts the `PATH` of the owner's login
// shell in its environment (`runner/main.ts`), and a start from a terminal
// keeps the `PATH` of that terminal. Such a `PATH` names folders that an
// agent can write: an agent runs as the runner user, and a thread with no
// place folder runs in the home folder. So a `git` that an agent put in
// `~/.local/bin` would run as the runner, with no sandbox.
//
// A program that comes with the system runs from `SYSTEM_PATH` only. A
// program that the owner installs, such as git or gh, runs from a trusted
// folder of the `PATH` only (`trustedPath`): one whose real path is outside
// the home folder, the temp folders and the data folder. The owner may need
// a newer git than the one of the system, as for a repository in the
// reftable format. The limit of this rule: a program outside those folders
// that the runner user owns, such as one in `/opt/homebrew/bin`, is trusted
// as much as the runner user is.
import { realpathSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"

import { defaultDataFolder } from "../launchd/paths"

/** The folders of the programs that come with macOS and Linux. */
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"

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

function real(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/**
 * The real paths of the folders that an agent can write: the home folder,
 * the temp folders and the data folder. On macOS `/tmp` and `/var` are links
 * to `/private`, so each one is a real path, as is each path it is compared
 * with.
 */
function writable(): string[] {
  const folders = [
    homedir(),
    tmpdir(),
    process.env.TMPDIR,
    "/tmp",
    "/private/tmp",
    "/var/folders",
    process.env.AGENTS_RUNNER_DATA ?? defaultDataFolder(),
  ]
  return folders.flatMap((folder) => {
    if (folder === undefined || folder === "") return []
    const path = real(folder) ?? folder
    // A home folder of `/` would hold each folder, so it counts as none.
    return path === "/" ? [] : [path]
  })
}

/** Whether `path` is `folder` or in it, by whole path segments. */
function inside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`)
}

/**
 * The real path of a folder that no agent can write, else null: absolute,
 * owned by root or by the runner user, not writable by others, and outside
 * each folder of `writable()`.
 */
function trustedFolder(folder: string, out: string[]): string | null {
  if (!isAbsolute(folder)) return null
  const path = real(folder)
  if (path === null || out.some((root) => inside(path, root))) return null
  try {
    const info = statSync(path)
    const owner = info.uid === 0 || info.uid === process.getuid?.()
    return info.isDirectory() && owner && (info.mode & 0o002) === 0
      ? path
      : null
  } catch {
    return null
  }
}

/**
 * The trusted folders of `path`, as real paths, then the system folders. The
 * `PATH` of each git and gh call, so a program that git or gh runs, such as
 * ssh or a credential helper, comes from a trusted folder too.
 */
export function trustedPath(path = process.env.PATH): string {
  const out = writable()
  const folders = [...(path ?? "").split(":"), ...SYSTEM_PATH.split(":")]
  const kept = new Set<string>()
  for (const folder of folders) {
    const trusted = trustedFolder(folder, out)
    if (trusted !== null) kept.add(trusted)
  }
  return [...kept].join(":")
}

const told = new Set<string>()

/**
 * The real path of a program that the owner installs, such as git, gh or an
 * agent, in a trusted folder of `path`, else null. The file is checked by
 * its real path, and that path is the one to run, so a link that an agent
 * points elsewhere later does not change what runs. It looks again at each
 * call, as the owner can install a program while the runner runs. When the
 * program is only in a folder that an agent can write, it logs that once.
 */
export function findOwnerTool(
  name: string,
  path = process.env.PATH,
): string | null {
  if (name.includes("/")) return null
  const out = writable()
  for (const folder of trustedPath(path).split(":")) {
    if (folder === "") continue
    const hit = Bun.which(name, { PATH: folder })
    const file = hit === null ? null : real(hit)
    if (file !== null && trustedFolder(dirname(file), out) !== null) {
      return file
    }
  }
  const skipped = Bun.which(name, { PATH: path ?? "" })
  if (skipped !== null && !told.has(skipped)) {
    told.add(skipped)
    console.warn(
      `runner: ${name} was not found outside your home folder and the temp folders. The one at ${skipped} is in a folder that an agent can write, so the runner does not run it.`,
    )
  }
  return null
}

/**
 * `findOwnerTool`, with a path in /usr/bin that does not exist when it finds
 * none, so a start fails as for a missing program.
 */
export function ownerTool(name: string): string {
  return findOwnerTool(name) ?? join("/usr/bin", name)
}
