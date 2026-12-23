// The places outside the data folder where a file that a thread writes runs
// code later, outside the sandbox of Claude Code and outside the runner: at
// the next login, the next shell, the next commit or the next session of
// Claude Code (runner issue 26, runner spec 5.9). The Claude driver denies
// each write there, next to the rule of the data folder.
//
// Claude Code 2.1.332 protects some of these names itself, but only under
// the folder that the session started in: its Bash sandbox writes only
// there, so its rules cover each place that sandboxed Bash can write, and
// its file tool list checks the Write and Edit tools only. A thread can
// write beyond that folder, so these rules hold in every folder. The setup
// that Claude Code uses on GitHub Actions denies the home rc files,
// `~/.claude`, `~/.claude.json`, `~/.gitconfig`, `~/.config/git`, `~/.ssh`,
// and the `.git/hooks` and `.git/config` of the checkout. These rules
// follow it, and add the files that the global git config includes.

import { lstatSync, readlinkSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve as resolvePath } from "node:path"

import { gitFolders, includePaths } from "../../github/git"
import { defaultAgentsFolder, defaultLogFolder } from "../../launchd/paths"
import { globAbove, rulePath } from "./rule-path"

type Env = Record<string, string | undefined>

/** The rc files that zsh reads, from `ZDOTDIR` or the home folder. */
const ZSH_FILES = [".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zlogout"]

/** The rc files that bash and sh read from the home folder. */
const BASH_FILES = [
  ".bashrc",
  ".bash_profile",
  ".bash_login",
  ".bash_logout",
  ".bash_aliases",
  ".profile",
]

/**
 * The parts of a Claude Code config folder that run code or instruct the
 * next session: hooks and the status line (settings), plugins, skills,
 * commands, subagents and the memory file. Not the whole folder: plan mode
 * writes the plan with the Write tool in its `plans` folder.
 */
const CLAUDE_FILES = ["settings.json", "settings.local.json", "CLAUDE.md"]
const CLAUDE_FOLDERS = ["hooks", "plugins", "skills", "commands", "agents"]

/**
 * The names that git, a hook manager, Claude Code or VS Code reads in any
 * checkout, at any depth. Git runs a hook at the next commit, and
 * `core.hooksPath` or `core.fsmonitor` in a git config runs a command
 * anywhere: the config of a submodule (`.git/modules`) and the
 * `config.worktree` of a linked worktree too. A pattern does not hold a
 * rename of the `.git` folder above it, so the checkout of the thread gets
 * exact rules too (`readCheckoutDeny`).
 * Husky, lefthook and pre-commit name the commands of the hooks. A project
 * `.claude/settings.json` holds hooks too. VS Code runs a task of
 * `.vscode/tasks.json` with `"runOn": "folderOpen"`.
 */
const ANY_DEPTH = [
  "**/.git/hooks/**",
  "**/.git/config",
  "**/.git/modules/**/hooks/**",
  "**/.git/modules/**/config",
  "**/.git/worktrees/*/config.worktree",
  "**/.husky/**",
  "**/lefthook.yml",
  "**/.lefthook.yml",
  "**/lefthook.yaml",
  "**/.lefthook.yaml",
  "**/.pre-commit-config.yaml",
  "**/.claude/settings.json",
  "**/.claude/settings.local.json",
  "**/.vscode/**",
]

/**
 * The `Edit` deny rules of each place where a written file runs code
 * later. The driver calls it once, at its start: the real path of a link on
 * the way is read then, before a thread can point that link elsewhere.
 * Each path goes through `rulePath`. A file or a folder that does not exist
 * yet gets its rule too, so the agent cannot make it. It throws
 * `LaterRunPathRefused` for a path that a rule cannot pin.
 */
export function denyLaterRun(home = homedir(), env: Env = process.env) {
  const files: string[] = []
  const folders: string[] = []
  const configHome = env.XDG_CONFIG_HOME ?? join(home, ".config")
  const configHomes = unique([configHome, join(home, ".config")])

  // Claude Code: its hooks, plugins and MCP servers run in its next
  // session, the owner's own sessions too, with no sandbox.
  for (const folder of unique([join(home, ".claude"), env.CLAUDE_CONFIG_DIR])) {
    files.push(...CLAUDE_FILES.map((name) => join(folder, name)))
    folders.push(...CLAUDE_FOLDERS.map((name) => join(folder, name)))
    files.push(join(folder, ".claude.json"))
  }
  files.push(join(home, ".claude.json"))

  // The shell: each start or end of a shell runs these, the Terminal of the
  // owner and each `zsh -c` too.
  for (const folder of unique([home, env.ZDOTDIR])) {
    files.push(...ZSH_FILES.map((name) => join(folder, name)))
  }
  files.push(...BASH_FILES.map((name) => join(home, name)))
  folders.push(...configHomes.map((folder) => join(folder, "fish")))

  // macOS loads each plist of the launch agents folder at login and runs
  // its program, the plist of the runner too. A key in `authorized_keys`
  // lets someone sign in, and `ProxyCommand` in `config` runs at the next
  // `ssh`. The logs of the runner run nothing, but the owner reads them
  // after an incident.
  folders.push(defaultAgentsFolder(home))
  folders.push(join(home, ".ssh"))
  folders.push(env.AGENTS_RUNNER_LOGS ?? defaultLogFolder(home))

  // The global git config: `core.hooksPath`, `core.fsmonitor`,
  // `core.pager` or a `!` alias runs a command in each checkout.
  files.push(join(home, ".gitconfig"))
  if (env.GIT_CONFIG_GLOBAL) files.push(env.GIT_CONFIG_GLOBAL)
  folders.push(...configHomes.map((folder) => join(folder, "git")))

  for (const path of [...files, ...folders].map((path) => resolvePath(path))) {
    if (globAbove(path)) throw new LaterRunPathRefused(path)
  }
  return unique([
    ...rulesOf(files, folders),
    ...ANY_DEPTH.map((pattern) => `Edit(//${pattern})`),
  ])
}

/**
 * A place of `denyLaterRun` that a rule cannot pin. A glob character in a
 * folder above the last one leaves that folder free to move, as for the
 * data folder (`DataFolderRefused`).
 */
export class LaterRunPathRefused extends Error {
  constructor(path: string) {
    super(
      `The path ${path} has one of * ? [ ] \\ in a folder above its last one, so the deny rule of a Claude thread cannot hold it. Rename that folder, or set the variable that names it to a folder with no such character.`,
    )
    this.name = "LaterRunPathRefused"
  }
}

/** The most includes in a row that the read of the global git config follows. */
const MAX_INCLUDE_DEPTH = 5
/** The most config files that the read of the global git config opens. */
const MAX_INCLUDE_FILES = 20

/**
 * The exact `Edit` rules of the checkout that holds `cwd`, and of each file
 * that the global git config includes. The driver reads them once, as it
 * starts, with the runner's git:
 * - A linked worktree's `.git` file names its git folder. A thread that
 *   points it at a folder of its own makes git run that folder's
 *   `core.fsmonitor` at the next `git status`.
 * - The shared `config` and `hooks`, and the `config.worktree` of the work
 *   tree. A pattern at any depth does not hold a rename of the `.git`
 *   folder above it, but the sandbox refuses to move a folder above an
 *   exact rule (live run of Claude Code 2.1.332).
 * - A file that `include.path` or `includeIf.<condition>.path` names runs
 *   code as the global config does.
 * It never rejects: a git that does not run gives no checkout rules.
 */
export async function readCheckoutDeny(
  cwd: string,
  home = homedir(),
  env: Env = process.env,
): Promise<string[]> {
  const [folders, includes] = await Promise.all([
    gitFolders(cwd),
    readIncludes(gitConfigFiles(home, env), home),
  ])
  const files = [...includes]
  const hooks: string[] = []
  if (folders !== null) {
    const dotGit = join(folders.top, ".git")
    if (isFile(dotGit)) files.push(dotGit)
    files.push(join(folders.common, "config"))
    files.push(join(folders.gitDir, "config.worktree"))
    hooks.push(join(folders.common, "hooks"))
  }
  return unique(rulesOf(files, hooks))
}

/** The global git config files, which git reads in each checkout. */
function gitConfigFiles(home: string, env: Env): string[] {
  const configHome = env.XDG_CONFIG_HOME ?? join(home, ".config")
  return unique([
    join(home, ".gitconfig"),
    join(configHome, "git", "config"),
    join(home, ".config", "git", "config"),
    env.GIT_CONFIG_GLOBAL,
  ])
}

/**
 * Each file that the config files include, at most `MAX_INCLUDE_DEPTH`
 * includes deep and with at most `MAX_INCLUDE_FILES` files read. It reads a
 * file only when its real path is in the home folder: a path outside gets
 * its rule but is not opened. Each condition of `includeIf` counts as met.
 */
async function readIncludes(
  roots: readonly string[],
  home: string,
): Promise<string[]> {
  const realHome = realOf(resolvePath(home))
  const found = new Set<string>()
  const read = new Set<string>()
  let level = roots.map((root) => resolvePath(root))
  for (let depth = 0; depth < MAX_INCLUDE_DEPTH && level.length > 0; depth++) {
    const next: string[] = []
    for (const file of level) {
      const real = realOf(file)
      if (read.has(real) || read.size >= MAX_INCLUDE_FILES) continue
      if (real !== realHome && !real.startsWith(`${realHome}/`)) continue
      read.add(real)
      // One file at a time, so the count bound holds.
      for (const value of await includePaths(file)) {
        const target = includeTarget(value, file, home)
        found.add(target)
        next.push(target)
      }
    }
    level = next
  }
  return [...found]
}

/**
 * The path that an include names, as git reads it: `~/` starts at the home
 * folder, and a relative path starts at the folder of the file that holds
 * the include.
 */
function includeTarget(value: string, file: string, home: string): string {
  if (value === "~" || value.startsWith("~/")) {
    return join(home, value.slice(1))
  }
  return resolvePath(dirname(file), value)
}

/** Whether the path is a file, not a folder or a link. */
function isFile(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

/** The rules of each file and each folder, with their real paths. */
function rulesOf(files: readonly string[], folders: readonly string[]) {
  return [
    ...withReal(files).map((path) => `Edit(/${rulePath(path)})`),
    ...withReal(folders).map((path) => `Edit(/${rulePath(path)}/**)`),
  ]
}

/**
 * Each path as an absolute path, plus its real path when a link is on the
 * way: a `~/.zshrc` that links into a dotfiles checkout is written there.
 */
function withReal(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const absolute = resolvePath(path)
    const real = realOf(absolute)
    return real === absolute ? [absolute] : [absolute, real]
  })
}

/**
 * The real path of a path, through the nearest folder above it that
 * exists. A `~/.config` that links into a dotfiles checkout moves
 * `~/.config/fish` there before the agent makes it. A link whose target
 * does not exist yet is followed too: a write through it makes the target,
 * and the sandbox checks the target. At most 40 links in a row, as macOS
 * allows (`MAXSYMLINKS`).
 */
function realOf(path: string, links = 0): string {
  try {
    return realpathSync(path)
  } catch {
    // It does not exist yet, or a link on the way names nothing yet.
  }
  if (links < 40) {
    try {
      const target = readlinkSync(path)
      return realOf(resolvePath(dirname(path), target), links + 1)
    } catch {
      // Not a link.
    }
  }
  const parent = dirname(path)
  return parent === path ? path : join(realOf(parent, links), basename(path))
}

/** The values with no `undefined` and no empty string, each once. */
function unique(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))]
}
