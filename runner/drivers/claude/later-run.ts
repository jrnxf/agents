// The places outside the data folder where a file that a thread writes runs
// code later, outside the sandbox of Claude Code and outside the runner: at
// the next login, the next shell, the next commit or the next session of
// Claude Code (runner issue 26, runner spec 5.9). The Claude driver denies
// each write there, next to the rule of the data folder.
//
// Claude Code 2.1.332 protects some of these names itself, but only in the
// folder that the session started in: its Bash sandbox resolves its list
// against the working folder, and its file tool list checks the Write and
// Edit tools only. A thread in the home folder, or with a checkout below
// it, could write the rest. The setup that Claude Code uses on GitHub
// Actions denies the home rc files, `~/.claude`, `~/.claude.json`,
// `~/.gitconfig`, `~/.config/git`, `~/.ssh`, and the `.git/hooks` and
// `.git/config` of the checkout. These rules follow it.

import { readlinkSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve as resolvePath } from "node:path"

import { defaultAgentsFolder, defaultLogFolder } from "../../launchd/paths"
import { rulePath } from "./driver"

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
 * `core.hooksPath` in `.git/config` points it at a hook folder anywhere.
 * Husky, lefthook and pre-commit name the commands of the hooks. A project
 * `.claude/settings.json` holds hooks too. VS Code runs a task of
 * `.vscode/tasks.json` with `"runOn": "folderOpen"`.
 */
const ANY_DEPTH = [
  "**/.git/hooks/**",
  "**/.git/config",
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
 * yet gets its rule too, so the agent cannot make it.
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
  folders.push(...configHomes.map((folder) => join(folder, "git")))

  return unique([
    ...withReal(files).map((path) => `Edit(/${rulePath(path)})`),
    ...withReal(folders).map((path) => `Edit(/${rulePath(path)}/**)`),
    ...ANY_DEPTH.map((pattern) => `Edit(//${pattern})`),
  ])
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
