// The path rule of the trust mark (runner spec 5.11). The store's first-start
// step and the repository list share it.
import { spawnSync } from "node:child_process"
import { lstatSync, realpathSync, statSync, type Stats } from "node:fs"
import { homedir, tmpdir, userInfo } from "node:os"
import { dirname, isAbsolute, join, sep } from "node:path"

/**
 * True when a mark on `mark` covers `path`: the same folder, or a folder
 * below it. A folder above is a whole part of the path, so `/a/b` covers
 * `/a/b/c` and not `/a/bc`. Both are real paths.
 */
export function covers(mark: string, path: string): boolean {
  if (path === mark) return true
  const prefix = mark.endsWith(sep) ? mark : mark + sep
  return path.startsWith(prefix)
}

/**
 * The real path of an absolute path of a folder that exists, or null. It
 * follows each link and `..`, and gives the case of the names on the disk.
 */
export function realFolder(folder: string): string | null {
  if (!isAbsolute(folder)) return null
  try {
    const real = realpathSync.native(folder)
    return statSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

/** The home folder, at its real path. */
export function realHome(): string {
  return realFolder(homedir()) ?? homedir()
}

/** A path that the rule read, with the facts of it. */
type Seen = { path: string; stat: Stats }

/** The rights of a macOS ACL entry that let a user change a file or a folder. */
const ACL_WRITE = new Set([
  "write",
  "append",
  "add_file",
  "add_subdirectory",
  "delete_child",
  "writesecurity",
  "chown",
])

/** The output of a command, or null when it fails. */
function output(command: string, args: string[]): string | null {
  try {
    const run = spawnSync(command, args, {
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
      timeout: 10_000,
    })
    return run.status === 0 ? run.stdout : null
  } catch {
    return null
  }
}

let privateGroupRead: boolean | undefined

/**
 * True when the group of the runner's user on Linux is the user's own: its
 * name is the user's name, it lists no members, and no other user has it
 * as the first group. A shared first group, such as `users`, holds other
 * local users. The rule reads it once.
 */
export function privateGroup(): boolean {
  if (privateGroupRead !== undefined) return privateGroupRead
  privateGroupRead = false
  const gid = process.getgid?.()
  if (gid === undefined) return false
  const user = userInfo().username
  const group = output("/usr/bin/getent", ["group", String(gid)])
  const [name, , , members] = (group ?? "").trim().split(":")
  if (name !== user || members !== "") return false
  const users = output("/usr/bin/getent", ["passwd"])
  if (users === null) return false
  privateGroupRead = users.split("\n").every((line) => {
    const [login, , , first] = line.split(":")
    return login === user || first !== String(gid)
  })
  return privateGroupRead
}

/**
 * True when the mode bits of `stat` let a user other than the runner's user
 * write it. Group write counts on macOS, where each local user is in the
 * group `staff`. On Linux it counts only for a group that is not the
 * runner's own private group (`privateGroup`).
 */
function othersWrite(stat: Stats): boolean {
  if ((stat.mode & 0o002) !== 0) return true
  if ((stat.mode & 0o020) === 0) return false
  if (process.platform === "darwin") return true
  return stat.gid !== process.getgid?.() || !privateGroup()
}

/**
 * True when an ACL of a seen path lets a user other than the runner's user
 * write it: the mode bits do not show an ACL. On macOS it reads each path
 * with `/bin/ls -lde`, and refuses an `allow` entry that grants a change to
 * any user or group but the runner's user. On Linux the group bits of a
 * file with an ACL are its mask, so an ACL grants write only with the group
 * write bit, and the rule refuses such a file when `ls` marks it with `+`.
 * A failed read counts as a grant.
 */
function aclWrite(seen: readonly Seen[]): boolean {
  const darwin = process.platform === "darwin"
  const paths = seen
    .filter((one) => darwin || (one.stat.mode & 0o020) !== 0)
    .map((one) => one.path)
  if (paths.length === 0) return false
  const listed = output("/bin/ls", [darwin ? "-lde" : "-ld", "--", ...paths])
  if (listed === null) return true
  const owner = `user:${userInfo().username}`
  for (const line of listed.split("\n")) {
    if (!darwin) {
      if (line.split(" ")[0]?.endsWith("+") === true) return true
      continue
    }
    const entry = /^\s*\d+: (.+)$/.exec(line)?.[1]
    if (entry === undefined) continue
    const words = entry.trim().split(/\s+/)
    if (!words.includes("allow") || words[0] === owner) continue
    const granted = (words.at(-1) ?? "").split(",")
    if (granted.some((right) => ACL_WRITE.has(right))) return true
  }
  return false
}

/**
 * True when the runner's user (or root, with `root`) owns the path of
 * `stat` and its mode bits let no other user write it.
 */
function ownedAlone(stat: Stats, root: boolean): boolean {
  const uid = process.getuid?.()
  if (uid !== undefined && stat.uid !== uid && !(root && stat.uid === 0)) {
    return false
  }
  return !othersWrite(stat)
}

/**
 * True when the runner's user owns the real folder `real` and no other user
 * can write to it by its mode bits. Another user who could write it could
 * put a hook or a `CLAUDE.md` in it, or remove a folder in it and make it
 * again. It adds the folder to `seen` for the ACL read.
 */
function ownFolder(real: string, seen: Seen[]): boolean {
  try {
    const stat = statSync(real)
    seen.push({ path: real, stat })
    return ownedAlone(stat, false)
  } catch {
    return false
  }
}

/**
 * The files and folders in a folder that Claude Code or git loads and runs
 * from: settings with hooks, MCP servers, memory, and the git config and
 * hooks that a `git status` or a commit runs.
 */
const LOADED = [
  ".claude",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".mcp.json",
  "CLAUDE.md",
  "CLAUDE.local.md",
  ".git",
  ".git/config",
  ".git/hooks",
]

/**
 * True when each file of `LOADED` in the folder `real` that exists is the
 * owner's alone: the runner's user or root owns it, and no other user can
 * write it. The folder can be the owner's, while a file in it that another
 * user can write puts a hook in the next turn. A link counts by its target.
 */
function ownLoaded(real: string, seen: Seen[]): boolean {
  for (const name of LOADED) {
    const path = join(real, name)
    try {
      lstatSync(path)
    } catch {
      continue
    }
    try {
      const stat = statSync(path)
      seen.push({ path, stat })
      if (!ownedAlone(stat, true)) return false
    } catch {
      return false
    }
  }
  return true
}

/**
 * True when each folder above `real` is the owner's alone: no other user
 * can write it, sticky or not, and the runner's user or root owns it.
 * Claude Code loads a `CLAUDE.md` from each folder above its working
 * folder, so a world-writable `/tmp` lets each local user put one above a
 * mark on `/tmp/x`. It adds each folder to `seen` for the ACL read.
 */
function ownAbove(real: string, seen: Seen[]): boolean {
  let folder = dirname(real)
  for (;;) {
    try {
      const stat = statSync(folder)
      seen.push({ path: folder, stat })
      if (!ownedAlone(stat, true)) return false
    } catch {
      return false
    }
    const up = dirname(folder)
    if (up === folder) return true
    folder = up
  }
}

/**
 * True when the mark on `mark` still trusts the real folder `real` below
 * it: the owner alone owns and can write each folder from `real` up to the
 * mark and the files that Claude Code loads from them (`ownLoaded`), and
 * each folder above the mark (`ownAbove`), with no ACL that lets another
 * user write one (`aclWrite`). The rule reads the disk at each check, so a
 * folder that another user opened or made again after the mark is not
 * trusted.
 */
export function ownPath(real: string, mark: string): boolean {
  if (!covers(mark, real)) return false
  const seen: Seen[] = []
  let folder = real
  for (;;) {
    if (!ownFolder(folder, seen) || !ownLoaded(folder, seen)) return false
    if (folder === mark) break
    const up = dirname(folder)
    if (up === folder) return false
    folder = up
  }
  return ownAbove(mark, seen) && !aclWrite(seen)
}

/**
 * The folders directly below the home folder that the first start never
 * marks: the owner did not put repositories there, and an app or a browser
 * writes them.
 */
const NOT_FIRST = new Set(["Library", "Downloads"])

/**
 * True when a mark on the real folder `real` trusts no more than the owner
 * meant (runner spec 5.11). A mark covers each folder below it, so the rule
 * refuses `/`, the home folder and each folder above it, and a folder that
 * holds the temp folder. It refuses a folder that another user owns or can
 * write (`ownFolder`, `aclWrite`), a folder with a file that Claude Code
 * loads that is not the owner's alone (`ownLoaded`), and a folder below one
 * that is not the owner's alone (`ownAbove`), so no folder in `/tmp` or
 * `/Users/Shared` holds a mark.
 * With `underHome`, for the first start, the folder must also be strictly
 * below the home folder, and not in `~/Library`, `~/Downloads` or a dot
 * folder directly below home: the first start marks a folder that the owner
 * did not name, so it keeps to the owner's own work. The socket leaves it
 * out, so a repository on a volume that the owner owns stays allowed.
 */
export function canHoldMark(
  real: string,
  rule: { underHome: boolean },
): boolean {
  const home = realHome()
  if (covers(real, home)) return false
  if (rule.underHome) {
    if (!covers(home, real)) return false
    const first = real.slice(home.length + 1).split(sep)[0] ?? ""
    if (NOT_FIRST.has(first) || first.startsWith(".")) return false
  }
  const temp = realFolder(tmpdir())
  if (temp !== null && covers(real, temp)) return false
  const seen: Seen[] = []
  return (
    ownFolder(real, seen) &&
    ownLoaded(real, seen) &&
    ownAbove(real, seen) &&
    !aclWrite(seen)
  )
}
