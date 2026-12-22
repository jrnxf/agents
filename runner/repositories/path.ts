// The path rule of the trust mark (runner spec 5.11). The store's first-start
// step and the repository list share it.
import { realpathSync, statSync, type Stats } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, isAbsolute, sep } from "node:path"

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

/**
 * True when a user other than the runner's user can write the folder of
 * `stat`. Group write counts on macOS, where each local user is in the
 * group `staff`. On Linux it counts only for a group that is not the
 * runner's own, as a private group of the user holds no one else.
 */
function othersWrite(stat: Stats): boolean {
  if ((stat.mode & 0o002) !== 0) return true
  if ((stat.mode & 0o020) === 0) return false
  if (process.platform === "darwin") return true
  return stat.gid !== process.getgid?.()
}

/**
 * True when the runner's user owns the real folder `real` and no other user
 * can write to it. Another user who could write it could put a hook or a
 * `CLAUDE.md` in it, or remove a folder in it and make it again.
 */
export function ownFolder(real: string): boolean {
  try {
    const stat = statSync(real)
    const uid = process.getuid?.()
    if (uid !== undefined && stat.uid !== uid) return false
    return !othersWrite(stat)
  } catch {
    return false
  }
}

/**
 * True when a folder above `real` is not the owner's alone: another user
 * can write it, sticky or not, or a user other than the runner's user and
 * root owns it. Claude Code loads a `CLAUDE.md` from each folder above its
 * working folder, so a world-writable `/tmp` lets each local user put one
 * above a mark on `/tmp/x`.
 */
function sharedAbove(real: string): boolean {
  const uid = process.getuid?.()
  let folder = dirname(real)
  for (;;) {
    try {
      const stat = statSync(folder)
      if (uid !== undefined && stat.uid !== uid && stat.uid !== 0) return true
      if (othersWrite(stat)) return true
    } catch {
      return true
    }
    const up = dirname(folder)
    if (up === folder) return false
    folder = up
  }
}

/**
 * True when the mark on `mark` still trusts the real folder `real` below
 * it: the owner alone owns and can write each folder from `real` up to the
 * mark, and each folder above the mark (`sharedAbove`). The rule reads the
 * disk at each check, so a folder that another user opened or made again
 * after the mark is not trusted.
 */
export function ownPath(real: string, mark: string): boolean {
  if (!covers(mark, real)) return false
  let folder = real
  for (;;) {
    if (!ownFolder(folder)) return false
    if (folder === mark) return !sharedAbove(mark)
    const up = dirname(folder)
    if (up === folder) return false
    folder = up
  }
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
 * write (`ownFolder`), and a folder below one that is not the owner's alone
 * (`sharedAbove`), so no folder in `/tmp` or `/Users/Shared` holds a mark.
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
  return ownFolder(real) && !sharedAbove(real)
}
