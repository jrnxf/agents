// The path rule of the trust mark (runner spec 5.11). The store's first-start
// step and the repository list share it.
import {
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"

import { aclWrite, ownedAlone, type Seen } from "./owner"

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
 * The file or folder at `path`, by its target when it is a link: "missing"
 * when nothing is there, null when a link has no target, else its real path
 * and facts.
 */
function target(path: string): Seen | "missing" | null {
  try {
    lstatSync(path)
  } catch {
    return "missing"
  }
  try {
    return { path: realpathSync.native(path), stat: statSync(path) }
  } catch {
    return null
  }
}

/**
 * True when the path, if it exists, is the owner's alone: the runner's user
 * or root owns it (its target, for a link), and no other user can write it.
 * It adds the real path to `seen`, so the ACL read reads the target and not
 * the link.
 */
function ownIfThere(path: string, seen: Seen[]): boolean {
  const found = target(path)
  if (found === "missing") return true
  if (found === null) return false
  seen.push(found)
  return ownedAlone(found.stat, true)
}

/**
 * The most entries that the rule reads below the `.claude` folders and the
 * git hooks of one check. A tree with more is not trusted: the check runs
 * before each turn, and a mark is for a repository, not a disk.
 */
export const LOADED_LIMIT = 3000

/** How many entries one check may still read (`LOADED_LIMIT`). */
type Budget = { left: number }

/**
 * True when each entry below the real folder `root` is the owner's alone
 * (`ownIfThere`), at any depth, past links to folders, but not in `skip`.
 * False when the walk reads more than the budget.
 */
function ownTree(
  root: string,
  seen: Seen[],
  budget: Budget,
  skip: ReadonlySet<string> = new Set(),
  walked: Set<string> = new Set([root]),
): boolean {
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return false
  }
  for (const name of names) {
    const path = join(root, name)
    if (skip.has(path)) continue
    budget.left -= 1
    if (budget.left < 0) return false
    const found = target(path)
    if (found === "missing") continue
    if (found === null) return false
    seen.push(found)
    if (!ownedAlone(found.stat, true)) return false
    if (!found.stat.isDirectory() || walked.has(found.path)) continue
    walked.add(found.path)
    if (!ownTree(found.path, seen, budget, skip, walked)) return false
  }
  return true
}

/**
 * The git folders of a work tree: `own`, the `.git` folder or the folder
 * that a `.git` file of a worktree names, and `common`, the folder with the
 * shared config and hooks. Null when a `.git` file names no folder.
 */
function gitFolders(gitPath: string, isFile: boolean) {
  if (!isFile) return { own: gitPath, common: gitPath }
  let text: string
  try {
    text = readFileSync(gitPath, "utf8")
  } catch {
    return null
  }
  const named = /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1]
  if (named === undefined) return null
  const own = realFolder(resolve(dirname(gitPath), named))
  if (own === null) return null
  let common = own
  try {
    const pointer = readFileSync(join(own, "commondir"), "utf8").trim()
    common = realFolder(resolve(own, pointer)) ?? ""
  } catch {
    // A worktree with no `commondir` shares nothing.
  }
  return common === "" ? null : { own, common }
}

/**
 * True when the git setup of the folder `real` is the owner's alone: its
 * `.git`, the config and each hook of the common git folder, and the
 * worktree config. A `git status` runs `core.fsmonitor` of the config, and
 * a commit of the agent runs the hooks. For a worktree, whose `.git` is a
 * file, the folders that it names and each folder above the common folder
 * count too.
 */
function ownGit(real: string, seen: Seen[], budget: Budget): boolean {
  const dotGit = join(real, ".git")
  const found = target(dotGit)
  if (found === "missing") return true
  if (found === null) return false
  seen.push(found)
  if (!ownedAlone(found.stat, true)) return false
  const isFile = !found.stat.isDirectory()
  const folders = gitFolders(found.path, isFile)
  if (folders === null) return false
  const { own, common } = folders
  if (isFile) {
    if (!ownFolder(own, seen) || !ownFolder(common, seen)) return false
    if (!ownAbove(common, seen, { memory: false })) return false
    if (!ownIfThere(join(own, "config.worktree"), seen)) return false
  }
  if (!ownIfThere(join(common, "config"), seen)) return false
  const hooks = target(join(common, "hooks"))
  if (hooks === "missing") return true
  if (hooks === null) return false
  seen.push(hooks)
  if (!ownedAlone(hooks.stat, true)) return false
  return !hooks.stat.isDirectory() || ownTree(hooks.path, seen, budget)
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
function ownLoaded(real: string, seen: Seen[], budget: Budget): boolean {
  for (const name of [".mcp.json", ...MEMORY]) {
    if (!ownIfThere(join(real, name), seen)) return false
  }
  const claude = target(join(real, ".claude"))
  if (claude === null) return false
  if (claude !== "missing") {
    seen.push(claude)
    if (!ownedAlone(claude.stat, true)) return false
    const skip = new Set([join(claude.path, "worktrees")])
    if (claude.stat.isDirectory()) {
      if (!ownTree(claude.path, seen, budget, skip)) return false
    }
  }
  return ownGit(real, seen, budget)
}

/**
 * True when each folder above `real` is the owner's alone: no other user
 * can write it, sticky or not, and the runner's user or root owns it. With
 * `memory`, the memory files in each one count too. Claude Code loads a
 * `CLAUDE.md` from each folder above its working folder, so a
 * world-writable `/tmp` lets each local user put one above a mark on
 * `/tmp/x`. It adds each folder to `seen` for the ACL read.
 */
function ownAbove(
  real: string,
  seen: Seen[],
  rule: { memory: boolean },
): boolean {
  let folder = dirname(real)
  for (;;) {
    try {
      const stat = statSync(folder)
      seen.push({ path: folder, stat })
      if (!ownedAlone(stat, true)) return false
    } catch {
      return false
    }
    if (rule.memory) {
      for (const name of MEMORY) {
        if (!ownIfThere(join(folder, name), seen)) return false
      }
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
  const seen: Seen[] = []
  const budget = { left: LOADED_LIMIT }
  let folder = real
  for (;;) {
    if (!ownFolder(folder, seen) || !ownLoaded(folder, seen, budget)) {
      return false
    }
    if (folder === mark) break
    const up = dirname(folder)
    if (up === folder) return false
    folder = up
  }
  return ownAbove(mark, seen, { memory: true }) && !aclWrite(seen)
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
    ownLoaded(real, seen, { left: LOADED_LIMIT }) &&
    ownAbove(real, seen, { memory: true }) &&
    !aclWrite(seen)
  )
}
