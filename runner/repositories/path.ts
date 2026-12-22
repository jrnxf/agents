// The path rule of the trust mark (runner spec 5.11). The store's first-start
// step and the repository list share it.
import { realpathSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { isAbsolute, sep } from "node:path"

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
 * True when a mark on the real folder `real` trusts no more than the owner
 * meant (runner spec 5.11). A mark covers each folder below it, so the rule
 * refuses `/`, the home folder and each folder above it, and a folder that
 * holds the temp folder. It refuses a folder that another user owns or that
 * each user can write, as `/tmp` is: another user could make a folder there.
 * With `underHome`, the folder must also be strictly below the home folder:
 * the first start marks a folder that the owner did not name, so it keeps
 * to the owner's own files. The socket leaves it out, so a repository on a
 * volume that the owner owns stays allowed.
 */
export function canHoldMark(
  real: string,
  rule: { underHome: boolean },
): boolean {
  const home = realHome()
  if (covers(real, home)) return false
  if (rule.underHome && !covers(home, real)) return false
  const temp = realFolder(tmpdir())
  if (temp !== null && covers(real, temp)) return false
  try {
    const stat = statSync(real)
    const uid = process.getuid?.()
    if (uid !== undefined && stat.uid !== uid) return false
    if ((stat.mode & 0o002) !== 0) return false
  } catch {
    return false
  }
  return true
}
