// The path rule of the trust mark (runner spec 5.11). The store's first-start
// step and the repository list share it.
import {
  lstatSync,
  opendirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  type Stats,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, sep } from "node:path"

import { configPaths, readConfig } from "./git-config"
import { aclWrite, ownedAlone, stickyKeeps, type Seen } from "./owner"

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
 * The most entries that the rule reads below the `.claude` folders, the git
 * hooks and a `core.hooksPath` of one check. A tree with more is not
 * trusted: the check runs before each turn, and a mark is for a repository,
 * not a disk.
 */
export const LOADED_LIMIT = 3000

/** The most links that one path may pass, as the limit of the kernel. */
const MAX_HOPS = 40

/**
 * The state of one check: each path that it read, for the ACL read
 * (`aclWrite`), how many entries it may still read (`LOADED_LIMIT`), and
 * each real folder that it found the owner's alone with each folder above.
 */
type Check = { seen: Seen[]; left: number; chains: Set<string> }

function newCheck(): Check {
  return { seen: [], left: LOADED_LIMIT, chains: new Set() }
}

/**
 * True when the runner's user owns the real folder `real` and no other user
 * can write to it by its mode bits. Another user who could write it could
 * put a hook or a `CLAUDE.md` in it, or remove a folder in it and make it
 * again. It adds the folder to the ACL read.
 */
function ownFolder(real: string, check: Check): boolean {
  try {
    const stat = lstatSync(real)
    check.seen.push({ path: real, stat })
    return stat.isDirectory() && ownedAlone(stat, false)
  } catch {
    return false
  }
}

/**
 * True when the real folder `real` and each folder above it are the
 * owner's alone: the runner's user or root owns each one, and no other user
 * can write it. Another user who could write one could swap a link or a
 * folder in it. A folder that others can write counts only when it keeps
 * the entry on the way from them (`stickyKeeps`): a root folder with the
 * sticky bit, and a root entry in it, as a home-manager link into
 * `/nix/store`. `below` is the entry in `real` that the check reads, when
 * there is one. It adds each folder to the ACL read. The cache holds only
 * folders that count on their own.
 */
function ownChain(
  real: string,
  check: Check,
  below: Stats | null = null,
): boolean {
  const walked: string[] = []
  let folder = real
  let entry = below
  for (;;) {
    if (check.chains.has(folder)) break
    let stat: Stats
    try {
      stat = lstatSync(folder)
    } catch {
      return false
    }
    check.seen.push({ path: folder, stat })
    if (!stat.isDirectory()) return false
    if (ownedAlone(stat, true)) walked.push(folder)
    else if (!stickyKeeps(stat, entry)) return false
    entry = stat
    const up = dirname(folder)
    if (up === folder) break
    folder = up
  }
  for (const one of walked) check.chains.add(one)
  return true
}

/**
 * Follows the parts `names` from the real folder `from`, one link at a
 * time, as the kernel does. Each folder that holds a link on the way, and
 * the folder of the end, must be the owner's alone with each folder above
 * it (`ownChain`): else another user could swap a link or the end, and the
 * next read would get their file. "missing" when nothing is at the path, no
 * link led there, and the last folder that the walk reached is the owner's
 * alone, so no other user can make the path. Null when a link leads nowhere
 * or a folder on the way is not the owner's. Else the real path of the end
 * and its facts.
 */
function walk(
  from: string,
  names: string[],
  check: Check,
): Seen | "missing" | null {
  let folder = from
  let stat: Stats | null = null
  let hops = 0
  const left = names.filter((name) => name !== "")
  while (left.length > 0) {
    const name = left.shift() ?? ""
    if (name === ".") continue
    if (name === "..") {
      // The walk leaves a folder that it entered: another user who can
      // write it could swap the folder on the way out.
      if (!ownChain(folder, check)) return null
      folder = dirname(folder)
      stat = null
      continue
    }
    const next = join(folder, name)
    let found: Stats
    try {
      found = lstatSync(next)
    } catch {
      return hops === 0 && ownChain(folder, check) ? "missing" : null
    }
    if (found.isSymbolicLink()) {
      hops += 1
      if (hops > MAX_HOPS || !ownChain(folder, check, found)) return null
      let to: string
      try {
        to = readlinkSync(next)
      } catch {
        return null
      }
      if (isAbsolute(to)) folder = sep
      left.unshift(...to.split(sep).filter((part) => part !== ""))
      continue
    }
    if (left.length > 0 && !found.isDirectory()) return null
    folder = next
    stat = found
  }
  if (stat === null) {
    try {
      stat = lstatSync(folder)
    } catch {
      return null
    }
  }
  if (!ownChain(dirname(folder), check, stat)) return null
  return { path: folder, stat }
}

/**
 * The file or folder at `path`, by its target when it is a link (`walk`).
 * The folder of `path` is a real path that the check holds.
 */
function target(path: string, check: Check): Seen | "missing" | null {
  return walk(dirname(path), [basename(path)], check)
}

/**
 * The file or folder that the path `named` gives, absolute or relative to
 * the real folder `from` (`walk`).
 */
function targetOf(
  from: string,
  named: string,
  check: Check,
): Seen | "missing" | null {
  return walk(isAbsolute(named) ? sep : from, named.split(sep), check)
}

/**
 * True when the path, if it exists, is the owner's alone: the runner's user
 * or root owns its target, no other user can write it, and no other user
 * can swap a link on the way (`target`). It adds the target to the ACL
 * read.
 */
function ownIfThere(path: string, check: Check): boolean {
  return ownFound(target(path, check), check)
}

/** `ownIfThere` for a path that `walk` already followed. */
function ownFound(found: Seen | "missing" | null, check: Check): boolean {
  if (found === "missing") return true
  if (found === null) return false
  check.seen.push(found)
  return ownedAlone(found.stat, true)
}

/**
 * True when each entry below the real folder `root` is the owner's alone
 * (`ownIfThere`), at any depth, past links to folders, but not in `skip`.
 * False when the walk reads more entries than the check may still read.
 */
function ownTree(
  root: string,
  check: Check,
  skip: ReadonlySet<string> = new Set(),
  walked: Set<string> = new Set([root]),
): boolean {
  let dir
  try {
    dir = opendirSync(root)
  } catch {
    return false
  }
  try {
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      const path = join(root, entry.name)
      if (skip.has(path)) continue
      check.left -= 1
      if (check.left < 0) return false
      const found = target(path, check)
      if (found === "missing") continue
      if (found === null) return false
      check.seen.push(found)
      if (!ownedAlone(found.stat, true)) return false
      if (!found.stat.isDirectory() || walked.has(found.path)) continue
      walked.add(found.path)
      if (!ownTree(found.path, check, skip, walked)) return false
    }
    return true
  } catch {
    return false
  } finally {
    dir.closeSync()
  }
}

/**
 * True when the folder that `found` gives, if it exists, is the owner's
 * alone with each entry below it (`ownTree`).
 */
function ownFoundTree(found: Seen | "missing" | null, check: Check): boolean {
  if (found === "missing") return true
  if (found === null || !ownFound(found, check)) return false
  return !found.stat.isDirectory() || ownTree(found.path, check)
}

/**
 * The text of a file that the check found the owner's alone, or null.
 */
function readOwn(path: string, check: Check): string | null {
  const found = target(path, check)
  if (found === "missing" || found === null || !ownFound(found, check)) {
    return null
  }
  try {
    return readFileSync(found.path, "utf8")
  } catch {
    return null
  }
}

/**
 * The git folders of a work tree whose `.git` is the file `gitPath`: `own`,
 * the folder that the file names, and `common`, the folder with the shared
 * config and hooks that `own/commondir` names. Each file and each folder on
 * the way must be the owner's alone: the `commondir` and `gitdir` files,
 * and `own` and `common` with each folder above them, so that no other user
 * can point git at a config of their own. `walk` checks the folders, as the
 * rule reads a file in each one. Null when one is not the owner's alone.
 */
function worktreeFolders(gitPath: string, check: Check) {
  const text = readOwn(gitPath, check)
  const named =
    text === null ? undefined : /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1]
  if (named === undefined) return null
  const own = targetOf(dirname(gitPath), named, check)
  if (own === "missing" || own === null || !own.stat.isDirectory()) return null
  if (!ownIfThere(join(own.path, "gitdir"), check)) return null
  const common = commonOf(own.path, check)
  return common === null ? null : { own: own.path, common }
}

/**
 * The common git folder of the git folder `own`: the folder that its
 * `commondir` file names, with the config and hooks that git runs. Git
 * reads the file in a plain `.git` folder too. `own` itself when there is no
 * such file. Null when the file or the folder is not the owner's alone.
 */
function commonOf(own: string, check: Check): string | null {
  const pointer = join(own, "commondir")
  if (target(pointer, check) === "missing") return own
  const pointed = readOwn(pointer, check)
  if (pointed === null) return null
  const common = targetOf(own, pointed.trim(), check)
  if (common === "missing" || common === null || !common.stat.isDirectory()) {
    return null
  }
  return common.path
}

/**
 * True when the git setup of the work tree `real` is the owner's alone: its
 * `.git`, the config, the worktree config and each hook of the git folder,
 * and each file and folder that the config names: each config file that
 * git reads, each included file, each entry below `core.hooksPath`, and each
 * program that a command of the config names by its path. A
 * `git status` runs `core.fsmonitor` of the config, and a commit of the
 * agent runs the hooks. A worktree, whose `.git` is a file, counts its own
 * git folder and the common one (`worktreeFolders`).
 */
function ownGit(real: string, check: Check): boolean {
  const found = target(join(real, ".git"), check)
  if (found === "missing") return true
  if (found === null || !ownFound(found, check)) return false
  const folders = found.stat.isDirectory()
    ? { own: found.path, common: commonOf(found.path, check) }
    : worktreeFolders(found.path, check)
  if (folders === null || folders.common === null) return false
  const { own, common } = folders
  if (!ownIfThere(join(own, "config.worktree"), check)) return false
  if (!ownIfThere(join(common, "config"), check)) return false
  if (!ownFoundTree(target(join(common, "hooks"), check), check)) return false
  const text = readConfig(real)
  if (text === null) return false
  const named = configPaths(text, homedir())
  for (const file of named.files) {
    if (!ownFound(targetOf(real, file, check), check)) return false
  }
  for (const hooks of named.hooks) {
    if (!ownFoundTree(targetOf(real, hooks, check), check)) return false
  }
  for (const program of named.programs) {
    const run = targetOf(real, program, check)
    // A word that names a device or a folder (`-F /dev/null`) runs nothing.
    if (run !== null && run !== "missing" && !run.stat.isFile()) continue
    if (!ownFound(run, check)) return false
  }
  return true
}

/** True when the folder `folder` holds a `.git`, as git looks for one. */
function hasGit(folder: string): boolean {
  try {
    lstatSync(join(folder, ".git"))
    return true
  } catch {
    return false
  }
}

/**
 * True when the repository that git finds above the mark, if any, is the
 * owner's alone (`ownGit`). Git looks for a `.git` in the folder of the
 * thread and then in each folder above it, and takes the first, so a mark
 * on a folder inside a repository (`R/sub`) runs the config and hooks of
 * `R/.git`. With a `.git` from `real` up to the mark, git stops there, and
 * `ownLoaded` checked it.
 */
function ownGitAbove(real: string, mark: string, check: Check): boolean {
  for (let folder = real; ; folder = dirname(folder)) {
    if (hasGit(folder)) return true
    if (folder === mark || dirname(folder) === folder) break
  }
  let folder = dirname(mark)
  for (;;) {
    if (hasGit(folder)) return ownGit(folder, check)
    const up = dirname(folder)
    if (up === folder) return true
    folder = up
  }
}

/** The memory files that Claude Code loads from a folder and each one above it. */
const MEMORY = ["CLAUDE.md", "CLAUDE.local.md"]

/**
 * True when each file and folder that Claude Code or git loads and runs
 * from in the folder `real` is the owner's alone: `.mcp.json`, the memory
 * files, each entry below `.claude` but its `worktrees` (settings with
 * hooks, the hook scripts, agents, skills, commands), and the git setup
 * (`ownGit`). The folder can be the owner's, while a file in it that
 * another user can write puts a hook in the next turn.
 */
function ownLoaded(real: string, check: Check): boolean {
  for (const name of [".mcp.json", ...MEMORY]) {
    if (!ownIfThere(join(real, name), check)) return false
  }
  const claude = target(join(real, ".claude"), check)
  if (claude === null) return false
  if (claude !== "missing") {
    check.seen.push(claude)
    if (!ownedAlone(claude.stat, true)) return false
    const skip = new Set([join(claude.path, "worktrees")])
    if (claude.stat.isDirectory() && !ownTree(claude.path, check, skip)) {
      return false
    }
  }
  return ownGit(real, check)
}

/**
 * True when each folder above `real` is the owner's alone (`ownChain`), and
 * each memory file in each one (`ownIfThere`). Claude Code loads a
 * `CLAUDE.md` from each folder above its working folder, so a
 * world-writable `/tmp` lets each local user put one above a mark on
 * `/tmp/x`.
 */
function ownAbove(real: string, check: Check): boolean {
  if (!ownChain(dirname(real), check)) return false
  let folder = dirname(real)
  for (;;) {
    for (const name of MEMORY) {
      if (!ownIfThere(join(folder, name), check)) return false
    }
    const up = dirname(folder)
    if (up === folder) return true
    folder = up
  }
}

/**
 * True when the mark on `mark` still trusts the real folder `real` below
 * it: the owner alone owns and can write each folder from `real` up to the
 * mark and what Claude Code and git load from them (`ownLoaded`), and each
 * folder above the mark with its memory files (`ownAbove`), with no ACL
 * that lets another user write one (`aclWrite`). The rule reads the disk at
 * each check, so a folder that another user opened or made again after the
 * mark is not trusted.
 */
export function ownPath(real: string, mark: string): boolean {
  if (!covers(mark, real)) return false
  const check = newCheck()
  let folder = real
  for (;;) {
    if (!ownFolder(folder, check) || !ownLoaded(folder, check)) return false
    if (folder === mark) break
    const up = dirname(folder)
    if (up === folder) return false
    folder = up
  }
  return (
    ownAbove(mark, check) &&
    ownGitAbove(real, mark, check) &&
    !aclWrite(check.seen)
  )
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
  const check = newCheck()
  return (
    ownFolder(real, check) &&
    ownLoaded(real, check) &&
    ownAbove(real, check) &&
    ownGitAbove(real, real, check) &&
    !aclWrite(check.seen)
  )
}
