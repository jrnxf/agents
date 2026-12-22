// The paths that the git config of a work tree names (runner spec 5.11):
// each config file that git reads, each file that an `include.path` or an
// `includeIf.*.path` names, `core.hooksPath`, and each program that a
// command of the config names by its path. The trust rule of
// `path.ts` checks each one, because another user who can write one of them
// can make git run a command. The parse of the text of `git config` is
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
 * The keys whose value is a command that git runs: a monitor, an editor, a
 * pager, a helper, a filter or a driver.
 */
const COMMAND_KEY =
  /^(core\.(fsmonitor|sshcommand|editor|pager|askpass)|sequence\.editor|gpg(\..+)?\.program|diff\.external|(filter|diff|merge)\..+\.(clean|smudge|process|textconv|command|driver)|credential(\..+)?\.helper)$/

/**
 * The program of a command, when the command names it by a path: its first
 * word, in quotes or not, when it holds a `/` or starts with `~/`. Null for
 * a program that git finds on the PATH, a shell function (`!`), and a value
 * such as `true` for `core.fsmonitor`.
 */
function programOf(command: string, home: string): string | null {
  const text = command.trim()
  const quote = text[0] === '"' || text[0] === "'" ? text[0] : null
  const word =
    quote === null
      ? (text.split(/\s/)[0] ?? "")
      : text.slice(1, Math.max(1, text.indexOf(quote, 1)))
  if (!word.includes("/") || word.startsWith("!")) return null
  return expandHome(word, home)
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
    } else if (COMMAND_KEY.test(key)) {
      const program = programOf(value, home)
      if (program !== null) programs.add(program)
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
        timeout: 10_000,
      },
    )
    return run.status === 0 ? run.stdout : null
  } catch {
    return null
  }
}
