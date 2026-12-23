// The paths that the git config of a work tree names (runner spec 5.11):
// each config file that git reads, each file that an `include.path` or an
// `includeIf.*.path` names, `core.hooksPath`, and each program that a
// command of the config names by its path. The trust rule of
// `path.ts` checks each one, because another user who can write one of them
// can make git run a command. The global and system config are not read:
// they are the owner's own setup, not the repository's. The parse of the text of `git config` is
// pure, so a test reads fixed text.
import { spawnSync } from "node:child_process"

/**
 * The paths of the config of one work tree, as git names them: each one is
 * absolute, or relative to the work tree. A relative path keeps its `..`
 * parts, because a `..` after a link goes to the folder above the target of
 * the link.
 */
export type ConfigPaths = {
  files: string[]
  hooks: string[]
  programs: string[]
}

/**
 * The keys whose value is a command that git runs (git-config(1)): a
 * monitor, an editor, a pager, a proxy, a helper, a filter, a driver, a
 * tool, a key command or a remote program.
 */
const COMMAND_KEY = new RegExp(
  "^(" +
    [
      "core\\.(fsmonitor|sshcommand|editor|pager|askpass|gitproxy)",
      "sequence\\.editor",
      "pager\\..+",
      "interactive\\.difffilter",
      "gpg(\\..+)?\\.program",
      "gpg\\.ssh\\.defaultkeycommand",
      "diff\\.external",
      "(filter|diff|merge)\\..+\\.(clean|smudge|process|textconv|command|driver)",
      "(difftool|mergetool|man|browser|guitool)\\..+\\.(cmd|path)",
      "credential(\\..+)?\\.helper",
      "remote\\..+\\.(uploadpack|receivepack)",
      "trailer\\..+\\.(command|cmd)",
      "tar\\..+\\.command",
      "sendemail\\.(smtpserver|sendmailcmd|tocmd|cccmd|headercmd)",
      "uploadpack\\.packobjectshook",
    ].join("|") +
    ")$",
)

/**
 * The keys whose value runs as a shell command only when it starts with
 * `!`: an alias, and the update mode of a submodule.
 */
const BANG_KEY = /^(alias\..+|submodule\..+\.update)$/

/**
 * The words of a command as the shell splits them: at a space and at each
 * of ``;&|()<>` ``, with the quotes and the backslashes removed. A leading
 * `!` (a shell command of git) is not part of a word.
 */
function wordsOf(command: string): string[] {
  const text = command.trim().replace(/^!/, "")
  const words: string[] = []
  let word = ""
  let quote: string | null = null
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? ""
    if (quote !== null) {
      if (char === quote) quote = null
      else if (char === "\\" && quote === '"' && at + 1 < text.length) {
        at += 1
        word += text[at] ?? ""
      } else word += char
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === "\\" && at + 1 < text.length) {
      at += 1
      word += text[at] ?? ""
    } else if (/[\s;&|()<>`]/.test(char)) {
      if (word !== "") words.push(word)
      word = ""
    } else {
      word += char
    }
  }
  if (word !== "") words.push(word)
  return words
}

/**
 * The paths that a command names: each word that holds a `/` (or starts
 * with `~/`), as the program or as a script that a program runs
 * (`sh /srv/x.sh`, `env /srv/x`, `true;/srv/x`). A word with no `/` is a
 * program that the shell finds on the PATH, or a plain argument.
 */
function programsOf(command: string, home: string): string[] {
  return wordsOf(command)
    .filter((word) => word.includes("/"))
    .map((word) => expandHome(word, home))
}

/** A path that git reads from a config value: `~/` is the home folder. */
function expandHome(value: string, home: string): string {
  return value.startsWith("~/") ? `${home}/${value.slice(2)}` : value
}

/** The folder part of a path, with no `..` removed. */
function folderOf(path: string): string {
  const at = path.lastIndexOf("/")
  if (at < 0) return "."
  return at === 0 ? "/" : path.slice(0, at)
}

/**
 * The paths that the output of `git config --includes --show-origin --null
 * --list` names. Each record is `file:<origin>`, a NUL, then the key, a
 * newline and the value, and a NUL. An include path is relative to the file
 * that holds it. `core.hooksPath` is relative to the work tree. An origin
 * that is not a file (`command line:`) names no path.
 */
export function configPaths(text: string, home: string): ConfigPaths {
  const fields = text.split("\0")
  const files = new Set<string>()
  const hooks = new Set<string>()
  const programs = new Set<string>()
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const origin = fields[at] ?? ""
    const entry = fields[at + 1] ?? ""
    if (!origin.startsWith("file:")) continue
    const file = origin.slice("file:".length)
    files.add(file)
    const cut = entry.indexOf("\n")
    const key = (cut < 0 ? entry : entry.slice(0, cut)).toLowerCase()
    const value = cut < 0 ? "" : entry.slice(cut + 1)
    if (value === "") continue
    const path = expandHome(value, home)
    if (key === "include.path" || /^includeif\..+\.path$/.test(key)) {
      files.add(path.startsWith("/") ? path : `${folderOf(file)}/${path}`)
    } else if (key === "core.hookspath") {
      hooks.add(path)
    } else if (
      COMMAND_KEY.test(key) ||
      (BANG_KEY.test(key) && value.trimStart().startsWith("!"))
    ) {
      for (const program of programsOf(value, home)) programs.add(program)
    }
  }
  return { files: [...files], hooks: [...hooks], programs: [...programs] }
}

/**
 * The text of the config of the work tree `folder`, or null when git fails.
 * It reads only the files of the repository: no system or global config,
 * which belong to the owner and not to the repository. `git config` runs no
 * hook, and `core.fsmonitor=false` keeps it from starting a monitor.
 */
export function readConfig(folder: string): string | null {
  try {
    const run = spawnSync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "config",
        "--includes",
        "--show-origin",
        "--null",
        "--list",
      ],
      {
        cwd: folder,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: process.env.HOME ?? "",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_TERMINAL_PROMPT: "0",
          LC_ALL: "C",
        },
        // A FIFO at an include path blocks the read. A check that waits
        // longer fails closed.
        timeout: 2_000,
      },
    )
    return run.status === 0 ? run.stdout : null
  } catch {
    return null
  }
}
