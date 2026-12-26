// The repository that git finds from a folder, and the paths that its config
// names (runner spec 5.11): each config file that git reads, each file that
// an `include.path` names, `core.hooksPath`, and each program that a
// command of the config names by its path. An `includeIf` is unsafe. The trust
// rule of `path.ts` checks each one, because another user who can write one
// of them can make git run a command. The global and system config are not
// read: they are the owner's own setup, not the repository's. The parse of
// the text of `git config` is pure, so a test reads fixed text.
import { spawnSync } from "node:child_process"
import { statSync } from "node:fs"
import { join } from "node:path"

import { ownerTool, trustedFile, trustedPath } from "../system/tools"

/**
 * The paths of the config of one repository, as git names them: each one is
 * absolute, or relative to the folder where git runs. A relative path keeps
 * its `..` parts, because a `..` after a link goes to the folder above the
 * target of the link. `programs` gives the program of each command of a
 * known tool (`commandPaths`) that names it by its path, and each path of
 * an `ext::` address. `asks` gives each shell setting: a command that is
 * not one of the known tool shapes, with its key, its file, its text and
 * each path that the reader finds in it (`addCommand`). Those paths are
 * not in `programs`: the trust rule checks them at each use of an approval
 * of the owner.
 * `tools` gives the setting of each program of a known tool by its path
 * (`commandPaths`), so that the trust rule can check where it is.
 * `unsafe` is true when the config holds an `includeIf`, whose file git may
 * take later, when an include path or `core.hooksPath` starts with
 * `~name`, `%(` or `:(`, which git expands or strips to a path that the
 * rule does not know, when an `ext::` address holds a word that the rule
 * cannot read, when the base of an `insteadOf` is the start of `ext::`,
 * which makes an `ext::` address from the rest of a remote address, when
 * the config sets `protocol.allow` or `protocol.ext.allow` to a value
 * other than `never`, which lets git run an `ext::` address from any key
 * that names a remote, and when a `remote.<name>.vcs` holds a `/`, which
 * makes git run `git-remote-<vcs>` as a path. `commands` is true when the config holds a command: a key
 * whose value git runs, or an `ext::` address, whose words git runs.
 * `keys` gives each key that names each path, with the config file that
 * sets it (`Setting`), in config order. A key is as git spells it: the
 * section and the name in lower case, and a quoted subsection as the config
 * spells it (`core.hookspath`, `filter.LFSx.clean`). Git folds an old-style
 * subsection (`[filter.LFSx]`) to lower case, and the key follows git.
 * `remotes` gives each local repository that a remote of the config names
 * (`localPath`), absolute or relative to the root of the work tree, and
 * `legacy` gives the old remote file that names a remote with no key.
 */
export type ConfigPaths = {
  files: string[]
  hooks: string[]
  programs: string[]
  asks: ShellSetting[]
  tools: Map<string, CommandSetting[]>
  unsafe: boolean
  commands: boolean
  keys: Map<string, Setting[]>
  remotes: string[]
  legacy: Map<string, string>
}

/**
 * A key of the config, and the absolute path of the config file that sets
 * it, as `git config --show-origin` gives it: `git config --file <file>
 * --unset-all <key>` removes it.
 */
export type Setting = { key: string; file: string }

/**
 * A setting of a command key, with `value`, the command as the config file
 * holds it.
 */
export type CommandSetting = Setting & { value: string }

/**
 * A shell setting (`ConfigPaths.asks`): its key, file and text, `paths`,
 * each path that the reader finds in its words (`addCommand`), absolute or
 * relative to the folder where the command runs, `unread`, true when the
 * reader cannot know each path (a `$`, a backtick), `placeholders`, each
 * placeholder that git fills with a file of the work tree (`%f`), and
 * `blocked`, true when git puts that file in the place of the program,
 * where no approval can pin it.
 */
export type ShellSetting = CommandSetting & {
  paths: string[]
  /**
   * The words of `paths` that the command runs: a program named by its
   * path, and a script that an interpreter runs (`runShape`).
   */
  runs: string[]
  /**
   * True when a program of the command reads code from the folder where it
   * runs, with no word that names the file (`make`, `npm`, `python3 -c`).
   */
  cwdCode: boolean
  unread: boolean
  placeholders: string[]
  blocked: boolean
}

/**
 * The keys whose value is a command that git runs (git-config(1)): a
 * monitor, an editor, a pager, a proxy, a helper, a filter, a driver, a
 * tool, a key command, a remote program, a mail program, a tunnel, a web
 * server or a hook of the config (`hook.<name>.command`, which git runs as
 * a hook, and the hook of `git gc`).
 */
const COMMAND_KEY = new RegExp(
  "^(" +
    [
      "core\\.(fsmonitor|sshcommand|editor|pager|askpass|gitproxy|alternaterefscommand)",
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
      "sendemail\\.(.+\\.)?(smtpserver|sendmailcmd|tocmd|cccmd|headercmd)",
      "uploadpack\\.packobjectshook",
      "hook\\..+\\.command",
      "gc\\.(recenthook|recentobjectshook)",
      "imap\\.tunnel",
      "instaweb\\.httpd",
      "svn(-remote\\..+)?\\.authorsprog",
      "lfs\\.extension\\..+\\.(clean|smudge)",
      "lfs\\.customtransfer\\..+\\.path",
    ].join("|") +
    ")$",
  "s",
)

/**
 * The keys of an alias. Each alias of a repository config counts as a
 * command, with a `!` or with none.
 */
const ALIAS_KEY = /^alias\..+$/s

/**
 * The keys whose value runs as a shell command only when it starts with
 * `!`: the update mode of a submodule.
 */
const BANG_KEY = /^submodule\..+\.update$/s

/** The keys whose value git runs as one path, with no shell (git 2.54). */
const PATH_KEY =
  /^(core\.(askpass|gitproxy)|gpg(\..+)?\.program|(difftool|mergetool|browser|man)\..+\.path|sendemail\.(.+\.)?smtpserver|svn\.authorsprog)$/s

/**
 * The keys whose value is a remote address: an `ext::` address is a command
 * that git runs (git-remote-ext(1)).
 */
const URL_KEY = /^remote\..+\.(url|pushurl)$/s

/** The prefix of an address of the `ext` transport. */
const EXT = "ext::"

/** The most times that a quoted word is split again (`sh -c '...'`). */
const MAX_DEPTH = 8

/**
 * A value of `core.fsmonitor` that git reads as a switch, not as a command:
 * a boolean, `0`, or a whole number of at most 9 digits that does not start
 * with `0`. Each other value counts as a command.
 */
const SWITCH = /^(true|false|yes|no|on|off|[+-]?(0|[1-9]\d{0,8}))$/i

/** One word of a command: `word` as the shell reads it, `raw` as written. */
type Word = { word: string; raw: string }

/**
 * The words of a command, when the shell reads it as plain words: split at
 * a space and a tab, with single quotes, double quotes and a backslash read
 * as the shell reads them. Null for each other command: one with a `$`, a
 * backtick, a line break or a NUL anywhere, one with one of `;&|()<>`, a
 * glob or a brace outside quotes, a `#` at the start of a word, a `~` other
 * than a `~/` at the start of a word, a quote that does not close, or a
 * backslash at the end.
 */
function literalWords(command: string): Word[] | null {
  if (/[$`\r\n\0]/.test(command)) return null
  const words: Word[] = []
  let word = ""
  let start = -1
  let quote: string | null = null
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at] ?? ""
    const next = command[at + 1] ?? ""
    if (quote === "'") {
      if (char === quote) quote = null
      else word += char
    } else if (quote === '"') {
      if (char === quote) quote = null
      else if (char === "\\" && (next === '"' || next === "\\")) {
        word += next
        at += 1
      } else word += char
    } else if (char === " " || char === "\t") {
      if (start >= 0) words.push({ word, raw: command.slice(start, at) })
      word = ""
      start = -1
    } else {
      if (start < 0) {
        if (char === "#" || (char === "~" && next !== "/")) return null
        start = at
      } else if (char === "~") return null
      if (/[;&|()<>*?[\]{}]/.test(char)) return null
      if (char === "'" || char === '"') quote = char
      else if (char === "\\") {
        if (at + 1 >= command.length) return null
        word += next
        at += 1
      } else word += char
    }
  }
  if (quote !== null) return null
  if (start >= 0) words.push({ word, raw: command.slice(start) })
  return words
}

/**
 * A tool whose own commands count as safe: the program word, the word after
 * it for each key that the tool writes (by section and name, `filter.clean`),
 * and each word that the tool writes after that one. Only the program word
 * may be quoted.
 */
type Tool = {
  program: (word: string) => boolean
  second: Readonly<Record<string, string>>
  later: RegExp
}

/**
 * The commands that git-lfs and git-crypt write to the config of a
 * repository. git-lfs writes its plain name under the keys of a filter.
 * git-crypt writes its own path in double quotes under the keys of a filter
 * and the text converter of a diff, with the name of a key after a
 * `--key-name=`.
 */
const TOOLS: readonly Tool[] = [
  {
    program: (word) => word === "git-lfs",
    second: {
      "filter.clean": "clean",
      "filter.smudge": "smudge",
      "filter.process": "filter-process",
    },
    later: /^(--skip|--|%f)$/,
  },
  {
    program: (word) =>
      word.endsWith("/git-crypt") &&
      !word.includes("%") &&
      trustedFile(word) !== null,
    second: {
      "filter.smudge": "smudge",
      "filter.clean": "clean",
      "diff.textconv": "diff",
    },
    later: /^--key-name=[A-Za-z0-9_-]+$/,
  },
]

/**
 * The words of a command as the shell splits them: at a space, a tab, a
 * newline and each of ``;&|()<>` ``, with the quotes and the backslashes
 * removed.
 */
function wordsOf(command: string, comments = false): string[] {
  const text = command.replace(/^[ \t\n]+|[ \t\n]+$/g, "")
  const words: string[] = []
  let word = ""
  let quote: string | null = null
  let quoted = false
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? ""
    if (quote !== null) {
      if (char === quote) quote = null
      else if (char === "\\" && quote === '"' && text[at + 1] === "\n") {
        at += 1
      } else if (
        char === "\\" &&
        quote === '"' &&
        /[$`"\\\n]/.test(text[at + 1] ?? "")
      ) {
        at += 1
        word += text[at] ?? ""
      } else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      quoted = true
    } else if (comments && char === "#" && word === "" && !quoted) {
      while (at + 1 < text.length && text[at + 1] !== "\n") at += 1
    } else if (char === "\\" && text[at + 1] === "\n") {
      at += 1
    } else if (char === "\\" && at + 1 < text.length) {
      at += 1
      word += text[at] ?? ""
    } else if (/[ \t\n;&|()<>`]/.test(char)) {
      if (word !== "") words.push(word)
      word = ""
      quoted = false
    } else {
      word += char
    }
  }
  if (word !== "") words.push(word)
  return words
}

/**
 * The words of an `ext::` command: git splits it at each space, with no
 * shell. `%%` is a `%`, and `%S`, `%s`, `%G` and `%V` are filled in by git.
 * Null when a word holds an escaped space (`% `), whose path the rule does
 * not rebuild.
 */
function extWordsOf(command: string): string[] | null {
  const words = command.split(" ").filter((word) => word !== "")
  if (words.some((word) => /(^|[^%])(%%)*%$/.test(word))) return null
  return words.map((word) => word.replaceAll("%%", "%"))
}

/**
 * The words that git runs from the value of the key `key` with no shell, as
 * git splits them: the value as one path for a `PATH_KEY` key (a proxy up
 * to the host part), and the words of a key that git splits itself. None
 * for a key that git runs with a shell.
 */
function plainWordsOf(key: string, value: string): string[] {
  if (key === "core.gitproxy") return [value.split(" for ")[0] ?? ""]
  if (PATH_KEY.test(key)) return [value]
  if (key === "instaweb.httpd") return value.split(/[ \t\n]+/)
  if (key !== "gpg.ssh.defaultkeycommand") return []
  const words: string[] = []
  let word = ""
  let quote: string | null = null
  for (let at = 0; at < value.length; at += 1) {
    const char = value[at] ?? ""
    if (quote === null && /[ \t\n\r]/.test(char)) {
      words.push(word)
      word = ""
    } else if (quote === null && (char === '"' || char === "'")) {
      quote = char
    } else if (char === quote) {
      quote = null
    } else {
      if (char === "\\" && quote !== "'") at += 1
      word += value[at] ?? ""
    }
  }
  words.push(word)
  return words
}

/**
 * Adds the paths that the words of a command name to `programs`: each word
 * that holds a `/` (or starts with `~/`), as the program or as a script that
 * a program runs (`sh /srv/x.sh`, `env /srv/x`, `true;/srv/x`), and the part
 * of a word after each `=` (`-oProxyCommand=/srv/x`). A word with a space
 * came from quotes, and a shell can run it again (`sh -c 'exec /srv/x'`), so
 * its words count too, and the check of a `$` is on those words. A word
 * that starts with `-` also names the path after its option letters
 * (`env -S/srv/x`, `ssh -F/srv/x`). A word with no `/` is a program that
 * the shell finds on the PATH, or a plain argument. False when a word holds
 * a path that the rule cannot know: a `$` or a backtick in a word with a
 * `/`, or a `~name`, also after a `:` (`PATH=/a:~bob/bin`).
 */
function addPrograms(
  words: string[],
  home: string,
  programs: Set<string>,
  depth = 0,
): boolean {
  for (const word of words) {
    // A word with a blank, a shell operator, a quote or a backslash is split
    // again, and its own words get the check of a `$`: `sh -c './bin/x "$@"'
    // --` runs `./bin/x`. As one word it is a path that no shell expands.
    const split = /[ \t\n;&|()<>'"\\]/.test(word)
    if (/^~[^/]/.test(word)) return false
    if (split) {
      if (depth >= MAX_DEPTH) return false
      const parts = new Set([...wordsOf(word), ...wordsOf(word, true)])
      if (!addPrograms([...parts], home, programs, depth + 1)) return false
    }
    // The shell expands a glob or a brace to paths that the rule does not
    // read (`/tm?/x`, `.{.,}/x`), and a word that starts with `.` can make
    // `..` with no `/` (`cd .?`, `cd .$E.`).
    else if (
      (word.includes("/") || word.startsWith(".")) &&
      /[$*?[{]/.test(word)
    ) {
      return false
    }
    const paths = pathsOf(word)
    if (paths === null) return false
    for (const path of paths) {
      if (!split && (/[$`]/.test(path) || /(^|:)~[^/]/.test(path))) {
        return false
      }
      programs.add(expandHome(path, home))
      // A shell does not expand a quoted `~`, and the rule reads the word
      // with its quotes removed, so the path also counts from the folder
      // where the command runs.
      if (path.startsWith("~/")) programs.add(path)
    }
  }
  return true
}

/**
 * The paths that one word can name: the word, the part after each `=`
 * (`-oProxyCommand=/srv/x`) and each item of a list there, and in a word
 * that starts with `-`, the part after each letter before the first `/`
 * (`-S/srv/x`, `-vF/srv/x`), when no `=` comes first. Only a part with a
 * `/` names a path. Null when the word sets the search path with a folder
 * that is not absolute, as that folder depends on where the command runs.
 */
function pathsOf(word: string): string[] | null {
  const path = /^PATH\+?=(.*)$/s.exec(word)?.[1]
  if (path?.split(":").some((folder) => !/^~?\//.test(folder))) return null
  const parts = word.split("=")
  const paths = new Set(parts.map((_, at) => parts.slice(at).join("=")))
  for (const tail of [...paths].slice(1)) {
    for (const item of tail.split(":")) paths.add(item)
  }
  // A git in the command drops the leading mark of its own alias.
  for (const part of paths) {
    if (part.startsWith("!")) paths.add(part.slice(1))
  }
  const stop = word.search(/[/=]/)
  if (word.startsWith("-") && word[stop] === "/") {
    for (let at = 1; at <= stop; at += 1) paths.add(word.slice(at))
  }
  return [...paths].filter((path) => path.includes("/"))
}

/**
 * Adds the paths that the command `command` names to `programs` (`addPrograms`).
 * False when the rule cannot know them: a backslash at the end of a line
 * joins two lines into one word, the output of a backtick can be any path,
 * and a `$` other than `$#` and `$?` (which are only digits) can make a
 * path with no `/` in sight: `$(...)`, `${IFS}`, `${PWD%${PWD#?}}` (a `/`
 * under dash too), a `$'\x2f'` of bash, and a positional parameter, which
 * the command can set from `~` and which git fills with a work-tree file
 * for a diff program.
 */
function addCommand(
  command: string,
  home: string,
  programs: Set<string>,
): boolean {
  if (/\\\r?\n/.test(command) || /`/.test(command)) return false
  if (/\$(?![#?])/.test(command)) return false
  // Git drops a leading `!` of an alias, a submodule update and a credential
  // helper, and keeps it for each other key, so both readings count.
  const text = command.trimStart()
  const bang = text.startsWith("!") ? wordsOf(text.slice(1)) : []
  return addPrograms([...wordsOf(command), ...bang], home, programs)
}

/**
 * Adds the path of the program of the command `command` of the key `key`
 * to `programs` when the command is one of the known tool shapes (`TOOLS`):
 * plain words (`literalWords`), the program of a tool, the word that the
 * tool writes for this key, and then only words that the tool writes, with
 * no quote. git-lfs names no path: the shell finds it on the `PATH`. The
 * path of git-crypt is one word, also with a space in it, and must be a
 * file that no agent can write (`trustedFile`): the path as written and its
 * real path both get the check. False for each other command: a shell
 * setting.
 */
function commandPaths(
  key: string,
  command: string,
  programs: Set<string>,
): boolean {
  const [program, second, ...later] = literalWords(command) ?? []
  if (program === undefined || second === undefined) return false
  const first = key.indexOf(".")
  const last = key.lastIndexOf(".")
  if (first === last) return false
  const slot = `${key.slice(0, first)}.${key.slice(last + 1)}`
  const tool = TOOLS.find(
    (one) => one.program(program.word) && one.second[slot] === second.raw,
  )
  if (tool === undefined) return false
  const plain = later.every(
    (one) => one.raw === one.word && tool.later.test(one.word),
  )
  if (!plain) return false
  if (program.word.includes("/")) {
    programs.add(program.word)
    programs.add(trustedFile(program.word) ?? program.word)
  }
  return true
}

/**
 * The keys whose command git gives a file of the work tree through a
 * placeholder: `%f` of a filter and of a git-lfs extension, and each one of
 * a merge driver (`%O`, `%A`, `%B`, `%L`, `%P`, `%S`, `%X`, `%Y`).
 */
const PLACEHOLDER_KEY =
  /^(filter\..+\.(clean|smudge)|merge\..+\.driver|lfs\.extension\..+\.(clean|smudge))$/s

/** True when a word holds a placeholder: a `%` and a letter, not `%%`. */
function placeholderIn(word: string): boolean {
  return /%[A-Za-z]/.test(word.replaceAll("%%", ""))
}

/** Each placeholder of the command of a `PLACEHOLDER_KEY` key, once. */
function placeholdersOf(key: string, command: string): string[] {
  if (!PLACEHOLDER_KEY.test(key)) return []
  return [...new Set(command.replaceAll("%%", "").match(/%[A-Za-z]/g) ?? [])]
}

/** The words that a shell skips before the program of a command. */
const BEFORE_PROGRAM = new Set([
  "!",
  "if",
  "then",
  "else",
  "elif",
  "while",
  "until",
  "do",
])

/**
 * The simple commands of a shell command: its text split at each `;`, `&`,
 * `|`, `(`, `)`, `{`, `}` and line break outside quotes, with a leading `!`
 * dropped. It splits at more places than a shell does, which only asks the
 * owner for less.
 */
function simpleCommands(command: string): string[] {
  const parts: string[] = []
  let part = ""
  let quote: string | null = null
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at] ?? ""
    if (quote !== null) {
      if (char === quote) quote = null
      part += char
    } else if (char === "'" || char === '"') {
      quote = char
      part += char
    } else if (char === "\\" && at + 1 < command.length) {
      part += char + (command[at + 1] ?? "")
      at += 1
    } else if (/[;&|(){}\n]/.test(char)) {
      parts.push(part)
      part = ""
    } else part += char
  }
  parts.push(part)
  return parts.map((one) => one.trimStart().replace(/^!/, ""))
}

/** A name with an optional version (`python3.12`, `bash5`). */
const versioned = (names: string) =>
  new RegExp(String.raw`^(${names})([0-9][0-9.]*)?$`)

/** The shells: their `-c` code is a command the rule reads again. */
const SHELL = versioned("sh|bash|zsh|dash|ksh|mksh|ash|fish|csh|tcsh")

/**
 * The programs that run a file or code they get as words, from the folder
 * where they run when the file has no `/` (`sh run.sh`, `python3 app`,
 * `. ./env.sh`).
 */
const INTERPRETER = versioned(
  "sh|bash|zsh|dash|ksh|mksh|ash|fish|csh|tcsh|python|pypy|node|nodejs|perl|ruby|php|lua|luajit|tclsh|wish|osascript|Rscript|awk|gawk|mawk|nawk|java|source|\\.|eval",
)

/**
 * The interpreters that load code from the folder where they run when they
 * get code or a module with no file: `python3 -c` and `-m` put that folder
 * first on the import path, as `node -e`, `lua -e` and `php -r` do.
 */
const CWD_IMPORT = versioned("python|pypy|node|nodejs|lua|luajit|php")

/**
 * The programs that read code or a task list from the folder where they
 * run, with no word that names the file: `make` reads the `Makefile`,
 * `npm` and `bun` the `package.json`, `cargo` a `build.rs`.
 */
const CWD_TOOL = versioned(
  "make|gmake|bmake|just|npm|npx|pnpm|pnpx|yarn|bun|bunx|deno|cargo|go|rake|bundle|gradle|gradlew|mvn|ant|uv|uvx|poetry|pipenv|pip|tox|nox|mise|direnv|task|invoke|composer|mix|dotnet|swift|sbt|lein|stack|cabal",
)

/**
 * The programs that run their later words as a command (`nice sh run.sh`,
 * `env -i ./x`, `busybox sh x`): `args`, the options that take the next
 * word, and `skip`, the count of words before the command.
 */
const WRAPPER = new Map<string, { args: string[]; skip: number }>([
  ["exec", { args: ["-a"], skip: 0 }],
  ["command", { args: [], skip: 0 }],
  ["builtin", { args: [], skip: 0 }],
  ["nohup", { args: [], skip: 0 }],
  ["setsid", { args: [], skip: 0 }],
  ["unbuffer", { args: [], skip: 0 }],
  ["busybox", { args: [], skip: 0 }],
  ["arch", { args: [], skip: 0 }],
  ["time", { args: ["-o", "-f", "--output", "--format"], skip: 0 }],
  ["env", { args: ["-u", "--unset"], skip: 0 }],
  ["nice", { args: ["-n", "--adjustment"], skip: 0 }],
  ["caffeinate", { args: ["-w", "-t"], skip: 0 }],
  ["stdbuf", { args: ["-i", "-o", "-e"], skip: 0 }],
  ["ionice", { args: ["-c", "-n", "-p"], skip: 0 }],
  ["timeout", { args: ["-s", "--signal", "-k", "--kill-after"], skip: 1 }],
  ["gtimeout", { args: ["-s", "--signal", "-k", "--kill-after"], skip: 1 }],
  ["chrt", { args: [], skip: 1 }],
  ["taskset", { args: [], skip: 1 }],
])

/**
 * The programs that run a command the text does not hold: from their input
 * (`xargs`, `parallel`), as another user (`sudo`, `doas`, `su`), or from a
 * string (`env -S`, `watch`, `flock -c`).
 */
const RUNS_UNSEEN =
  /^(xargs|parallel|sudo|doas|su|runuser|pkexec|script|flock|watch)$/

/** The options of an interpreter that load more code from a folder. */
const LOAD_OPTION =
  /^(-[IMr].*|--require(=.*)?|--import(=.*)?|--loader(=.*)?|--experimental-loader(=.*)?|--preload(=.*)?|-cp|-classpath|--class-path(=.*)?)$/

/**
 * The options that make a command run in another folder, so a relative path
 * of the text would count from a folder that the check does not know.
 */
const MOVE_WORD =
  /^(cd|pushd|popd|chdir|-C.*|--git-dir(=.*)?|--work-tree(=.*)?|--directory(=.*)?|--chdir(=.*)?|-exec|-execdir|-ok|-okdir)$/

/** The keys whose program git gives the file of the work tree as its last word. */
const APPENDS_FILE = /^(diff\..+\.(textconv|command)|diff\.external)$/s

/**
 * A simple command with each redirect taken out: `words`, the words left,
 * and `inputs`, the file of each `<` redirect, which an interpreter with no
 * script reads as its code (`sh < run.sh`, `sh 0<run.sh`).
 */
function redirects(part: string): { words: string[]; inputs: string[] } {
  let text = ""
  const inputs: string[] = []
  let quote: string | null = null
  for (let at = 0; at < part.length; at += 1) {
    const char = part[at] ?? ""
    if (quote !== null) {
      if (char === quote) quote = null
      text += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      text += char
      continue
    }
    if (char === "\\") {
      text += char + (part[at + 1] ?? "")
      at += 1
      continue
    }
    if (char !== "<" && char !== ">") {
      text += char
      continue
    }
    // The digits of a file descriptor before the redirect go with it.
    text = text.replace(/[0-9]+$/, "")
    let next = at
    while (/[<>&]/.test(part[next + 1] ?? "")) next += 1
    while (/[ \t]/.test(part[next + 1] ?? "")) next += 1
    let target = ""
    while (next + 1 < part.length && !/[\s<>]/.test(part[next + 1] ?? "")) {
      next += 1
      target += part[next] ?? ""
    }
    if (char === "<" && part[at + 1] !== "<") {
      inputs.push(...wordsOf(target))
    }
    text += " "
    at = next
  }
  return { words: wordsOf(text), inputs }
}

/**
 * How the command `command` of the key `key` runs files (runner spec
 * 5.11). `runs`: each word in a place that runs: the program, each word
 * after a wrapper (`nice`, `env`), and each word that an interpreter runs.
 * That is its first word when no option comes before it, else each word
 * that is not an option, as an option can take the next word, and the file
 * of a `<` redirect. `scripts`: the words of `runs` that name a file from
 * the folder where the command runs even with no `/`, and the files of a
 * Python module. `cwdCode`: a program reads code from the folder where it
 * runs with no word that names it (`make`, `python3 -c`). `blocked`: no
 * approval can take the command, as the rule cannot know what it runs: a
 * placeholder that git fills with a file of the work tree in a place that
 * runs or after code (`%f`, `sh %f`, `sh -c '...' %f`), an interpreter that
 * reads its code from a pipe, a word with a `$` or a backtick in a place
 * that runs, an option that loads more code (`perl -Ilib`), a program that
 * runs a command from its input or as another user (`xargs`, `sudo`), or a
 * move to another folder (`cd`, `git -C`), from which each relative path of
 * the text counts.
 */
function runShape(
  key: string,
  command: string,
): {
  runs: Set<string>
  scripts: string[]
  cwdCode: boolean
  blocked: boolean
} {
  const runs = new Set<string>()
  const scripts: string[] = []
  let cwdCode = false
  let blocked = false
  const placeholders = PLACEHOLDER_KEY.test(key) || APPENDS_FILE.test(key)
  const run = (word: string, script: boolean) => {
    runs.add(word)
    if (script) scripts.push(word)
    // Code with a space can hold a `$` (`awk '{print $1}'`).
    if (/[$`]/.test(word) && !/\s/.test(word)) blocked = true
    if (placeholders && placeholderIn(word)) blocked = true
  }
  const read = (text: string, depth: number) => {
    // A shell in a shell in a shell: the rule stops reading.
    if (depth > 4) {
      blocked = true
      return
    }
    for (const part of simpleCommands(text)) {
      const { words, inputs } = redirects(part)
      if (words.some((word) => MOVE_WORD.test(word))) blocked = true
      const placeholder =
        placeholders && placeholderIn(part.replaceAll("%%", ""))
      let at = words.findIndex(
        (word) =>
          !BEFORE_PROGRAM.has(word) && !/^[A-Za-z_][A-Za-z0-9_]*=/s.test(word),
      )
      if (at < 0) continue
      // A wrapper runs the command in its later words (`nice -n 5 sh x`).
      let name = (words[at] ?? "").split("/").at(-1) ?? ""
      for (let wrapper = WRAPPER.get(name); wrapper !== undefined;) {
        run(words[at] ?? "", false)
        if (
          name === "env" &&
          words.some((word) => /^(-S|--split)/.test(word))
        ) {
          blocked = true
        }
        let next = at + 1
        let skip = wrapper.skip
        for (; next < words.length; next += 1) {
          const word = words[next] ?? ""
          if (wrapper.args.includes(word)) next += 1
          else if (word.startsWith("-")) continue
          else if (/^[A-Za-z_][A-Za-z0-9_]*=/s.test(word)) continue
          else if (skip > 0) skip -= 1
          else break
        }
        at = next
        name = (words[at] ?? "").split("/").at(-1) ?? ""
        wrapper = WRAPPER.get(name)
      }
      if (at >= words.length) continue
      run(words[at] ?? "", false)
      if (RUNS_UNSEEN.test(name)) blocked = true
      if (CWD_TOOL.test(name)) cwdCode = true
      if (!INTERPRETER.test(name)) continue
      if (name === "eval") {
        read(words.slice(at + 1).join(" "), depth + 1)
        if (placeholder) blocked = true
        continue
      }
      interpreter(name, words.slice(at + 1), inputs, placeholder, depth)
    }
  }
  const interpreter = (
    name: string,
    later: string[],
    inputs: string[],
    placeholder: boolean,
    depth: number,
  ) => {
    const shell = SHELL.test(name)
    const awk = /^[gmn]?awk/.test(name)
    const isCode = (word: string) =>
      shell
        ? /^-[a-zA-Z]*c[a-zA-Z]*$/.test(word)
        : /^(-[a-zA-Z]*[cefmp]|--eval|--command|--file|--module|--print)$/.test(
            word,
          )
    // `sh -s` and `-` read the code from the input.
    if (later.includes("-")) blocked = true
    if (shell && later.some((word) => /^-[a-zA-Z]*s/.test(word))) {
      blocked = true
    }
    if (!shell && later.some((word) => LOAD_OPTION.test(word))) blocked = true
    if (later.some((word) => /@(include|load)\b/.test(word))) cwdCode = true
    const code = later.findIndex(isCode)
    if (code >= 0) {
      // The code is in the text. A shell gets it read again, and each later
      // word can be a file that the code runs (`sh -c '. "$0"' x`).
      if (placeholder) blocked = true
      const option = later[code] ?? ""
      const body = later[code + 1] ?? ""
      if (shell) read(body, depth + 1)
      else if (option.endsWith("m") || option === "--module") {
        const module = body.replaceAll(".", "/")
        run(`${module}.py`, true)
        run(module, true)
        if (CWD_IMPORT.test(name)) cwdCode = true
      } else if (option.endsWith("f") || option === "--file") run(body, true)
      else {
        if (CWD_IMPORT.test(name)) cwdCode = true
        // Code with no space or `$` may be a file the option takes.
        if (!/[\s$`]/.test(body)) run(body, true)
      }
      for (const word of later.slice(code + 2)) {
        if (!word.startsWith("-")) run(word, true)
      }
      return
    }
    const plain = later.filter((word) => !word.startsWith("-"))
    if (plain.length === 0 && inputs.length === 0) {
      // No script and no redirect: the code comes from a pipe.
      blocked = true
      return
    }
    for (const input of inputs) run(input, true)
    const first = later[0]
    if (first !== undefined && !first.startsWith("-")) {
      // No option before the script: the later words are its data. Awk
      // takes its code there.
      if (!/\s/.test(first)) run(first, true)
      else if (!awk) blocked = true
      return
    }
    // An option can take the next word, so each word may be the script.
    if (placeholder) blocked = true
    for (const word of plain) {
      if (!/\s/.test(word)) run(word, true)
      else if (shell) blocked = true
    }
  }
  read(APPENDS_FILE.test(key) ? `${command} %f` : command, 0)
  return {
    runs,
    // A placeholder, an option and a word with a space name no file to pin.
    scripts: scripts.filter(
      (word) =>
        word !== "" &&
        !word.startsWith("-") &&
        !/\s/.test(word) &&
        !/[$`]/.test(word) &&
        !placeholderIn(word),
    ),
    cwdCode,
    blocked,
  }
}

/** A path that git reads from a config value: `~/` is the home folder. */
function expandHome(value: string, home: string): string {
  return value.startsWith("~/") ? `${home}/${value.slice(2)}` : value
}

/**
 * True when git reads a path value of the config as the rule does: git also
 * expands `~name/` (the home folder of a user) and `%(prefix)/` (the
 * folder of git itself), and strips a leading `:(optional)`, which the
 * rule does not.
 */
function knownPath(value: string): boolean {
  return !/^~(?!\/)/.test(value) && !/^[%:]\(/.test(value)
}

/** The folder part of a path, with no `..` removed. */
function folderOf(path: string): string {
  const at = path.lastIndexOf("/")
  if (at < 0) return "."
  return at === 0 ? "/" : path.slice(0, at)
}

/**
 * The keys whose value names a remote: its address and its push address,
 * and the remote of a branch or of each push, which git takes as an address
 * when it is not the name of a remote.
 */
const REMOTE_KEY =
  /^(remote\..+\.(url|pushurl)|branch\..+\.(remote|pushremote)|remote\.pushdefault)$/s

/**
 * The path of the local repository that a remote address names, or null
 * for an address of the network or of a remote helper (`<name>::`). Git
 * takes an address with no `:`, or with a `/` before its first `:`, as a
 * path from the root of the work tree, and expands `~` and `~/`. Git
 * decodes each `%xx` of a `file://` address first, and then takes the path
 * from the first `/` after its host (`parse_connect_url`). False when the
 * rule cannot know the path: a `~name`, a `%xx` that is not UTF-8, and a
 * `file://` address with a `[` (a host that git reads another way) or a
 * `%00` (which git keeps as it is).
 */
function localPath(address: string, home: string): string | null | false {
  if (/^[a-z][a-z0-9+.-]*::/i.test(address)) return null
  const at = address.indexOf("://")
  if (at >= 0) {
    if (address.slice(0, at) !== "file") return null
    let rest: string
    try {
      rest = decodeURIComponent(
        address.slice(at + 3).replaceAll(/%(?![0-9a-f]{2})/gi, "%25"),
      )
    } catch {
      return false
    }
    if (rest.includes("[") || address.includes("%00")) return false
    const slash = rest.indexOf("/")
    return slash < 0 ? null : rest.slice(slash)
  }
  const colon = address.indexOf(":")
  const slash = address.indexOf("/")
  if (colon >= 0 && (slash < 0 || slash > colon)) return null
  if (/^~[^/]/.test(address)) return false
  if (address === "~") return home
  return expandHome(address, home)
}

/**
 * The paths that the output of `git config --includes --show-origin --null
 * --list` names. Each record is `file:<origin>`, a NUL, then the key, a
 * newline and the value, and a NUL. An include path is relative to the file
 * that holds it. `core.hooksPath` is relative to the work tree. An origin
 * that is not a file (`command line:`) names no path. Each address of an
 * old remote file of the git folder (`legacy`, with its file) counts too.
 */
export function configPaths(
  text: string,
  home: string,
  legacy: readonly (readonly [string, string])[] = [],
): ConfigPaths {
  const fields = text.split("\0")
  const files = new Set<string>()
  const hooks = new Set<string>()
  const programs = new Set<string>()
  const asks: ShellSetting[] = []
  const tools = new Map<string, CommandSetting[]>()
  const keys = new Map<string, Setting[]>()
  const remotes = new Set<string>()
  // Each address with the key that names it and the config file that sets
  // the key, or with the old remote file.
  const addresses: [string, Setting | string][] = legacy.map(
    ([address, file]) => [address, file],
  )
  const legacyFiles = new Map<string, string>()
  const rewrites: [string, string, Setting][] = []
  const keyOf = (paths: Iterable<string>, key: string, file: string) => {
    for (const path of paths) {
      const list = keys.get(path) ?? []
      if (!list.some((one) => one.key === key && one.file === file)) {
        list.push({ key, file })
      }
      keys.set(path, list)
    }
  }
  let unsafe = false
  let commands = false
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const origin = fields[at] ?? ""
    const entry = fields[at + 1] ?? ""
    if (!origin.startsWith("file:")) continue
    const file = origin.slice("file:".length)
    files.add(file)
    const cut = entry.indexOf("\n")
    // Git gives the section and the name in lower case, and a quoted
    // subsection (`url.<base>.insteadOf`) as the config spells it. Git folds
    // an old-style subsection (`[filter.LFSx]`) to lower case.
    // The rule matches `key`, and `keys` keeps `named`, the spelling that
    // `git config --unset` takes.
    const named = cut < 0 ? entry : entry.slice(0, cut)
    const key = named.toLowerCase()
    const value = cut < 0 ? "" : entry.slice(cut + 1)
    const base = /^url\.(.*)\.(insteadof|pushinsteadof)$/is.exec(named)?.[1]
    const ext = base?.startsWith(EXT)
      ? base
      : URL_KEY.test(key) && value.startsWith(EXT)
        ? value
        : null
    // Git runs an `ext::` address only when the config allows the `ext`
    // transport. An allow in the repository lets an `ext::` address of any
    // key run (`branch.<name>.remote`, an `insteadOf` that adds `ext::`).
    // Git stops on a value that it does not know, and on no value.
    if (
      (key === "protocol.allow" || key === "protocol.ext.allow") &&
      value !== "never"
    ) {
      unsafe = true
      continue
    }
    // A base that is the start of `ext::` (`ext`, `e`, an empty one) makes
    // an `ext::` address from the rest of the address of a remote, which may
    // be in another file, so the rule does not know its words.
    if (base !== undefined && EXT.startsWith(base) && base !== EXT) {
      unsafe = true
      commands = true
      continue
    }
    if (ext !== null) {
      // The paths of this entry alone, so the key names no earlier program.
      const mine = new Set<string>()
      const words = extWordsOf(ext.slice(EXT.length))
      if (words === null || !addPrograms(words, home, mine)) unsafe = true
      for (const path of mine) programs.add(path)
      keyOf(mine, named, file)
      commands = true
      continue
    }
    // A push to a local repository runs its hooks. Git rewrites an address
    // that starts with the value of an `insteadOf` (an empty one matches
    // each address) to start with its base.
    if (REMOTE_KEY.test(key)) addresses.push([value, { key: named, file }])
    if (base !== undefined) rewrites.push([base, value, { key: named, file }])
    if (value === "") continue
    // Git runs `git-remote-<vcs>` for a remote with a `vcs`, and a name with
    // a `/` runs as a path from the work tree, which the rule does not read.
    if (/^remote\..+\.vcs$/s.test(key) && value.includes("/")) {
      unsafe = true
      commands = true
      continue
    }
    // Git takes an `includeIf` file only when its condition holds, and it
    // lists the keys of the file only then. The branch (`onbranch:`), the
    // remotes (`hasconfig:`) and the path of the agent's folder (`gitdir:`
    // through a link) can differ at the agent's git call, so the rule cannot
    // know that the file stays out.
    if (/^includeif\..+\.path$/s.test(key)) {
      unsafe = true
      continue
    }
    if (
      (key === "include.path" || key === "core.hookspath") &&
      !knownPath(value)
    ) {
      unsafe = true
      continue
    }
    const path = expandHome(value, home)
    if (key === "include.path") {
      const included = path.startsWith("/") ? path : `${folderOf(file)}/${path}`
      files.add(included)
      keyOf([included], named, file)
    } else if (key === "core.hookspath") {
      hooks.add(path)
      keyOf([path], named, file)
    } else if (
      COMMAND_KEY.test(key) ||
      ALIAS_KEY.test(key) ||
      (BANG_KEY.test(key) && value.trimStart().startsWith("!"))
    ) {
      // Git reads a switch value of `core.fsmonitor` and runs nothing.
      if (key === "core.fsmonitor" && SWITCH.test(value)) continue
      const mine = new Set<string>()
      // The paths of a shell setting go with its ask, not to `programs`:
      // the trust rule checks them after the owner's approval, and pins
      // each one that a thread can write (`path.ts`).
      const shell = !commandPaths(key, value, mine)
      if (!shell) {
        for (const path of mine) {
          const settings = tools.get(path) ?? []
          tools.set(path, [...settings, { key: named, file, value }])
        }
      }
      const unread = shell && !addCommand(value, home, mine)
      // Git expands `~/` in some of these keys only, so each path counts
      // with and without it.
      for (const word of plainWordsOf(key, value)) {
        const paths = pathsOf(word)
        if (paths === null) unsafe = true
        for (const path of paths ?? []) {
          mine.add(path).add(expandHome(path, home))
        }
      }
      // Git runs a helper with no mark that is not an absolute path as a
      // command of its own, which reads a name with a folder in it from the
      // folder where git runs.
      if (
        /^credential(\..+)?\.helper$/s.test(key) &&
        !/^[!/]/.test(value) &&
        !addCommand(`git-credential-${value}`, home, mine)
      ) {
        unsafe = true
      }
      if (shell) {
        const shape = runShape(key, value)
        for (const word of shape.scripts) mine.add(word)
        asks.push({
          key: named,
          file,
          value,
          paths: [...mine],
          runs: [...mine].filter((word) => shape.runs.has(word)),
          cwdCode: shape.cwdCode,
          unread,
          placeholders: placeholdersOf(key, value),
          blocked: shape.blocked,
        })
      } else {
        for (const path of mine) programs.add(path)
        keyOf(mine, named, file)
      }
      commands = true
    }
  }
  // Each address counts as it is and with each rewrite, and so does each
  // base, as the rest of an address may come from another config. A
  // rewritten address names the key of the rewrite: without that line, git
  // takes the address as it is, which counts on its own.
  const candidates: [string, Setting | string][] = [
    ...addresses.flatMap(([address, by]) => [
      [address, by] as [string, Setting | string],
      ...rewrites
        .filter(([, prefix]) => address.startsWith(prefix))
        .map(([base, prefix, rewrite]): [string, Setting] => [
          base + address.slice(prefix.length),
          rewrite,
        ]),
    ]),
    ...rewrites.map(([base, , rewrite]): [string, Setting] => [base, rewrite]),
  ]
  for (const [address, by] of candidates) {
    const path = localPath(address, home)
    if (path === false) unsafe = true
    else if (path !== null) {
      remotes.add(path)
      if (typeof by !== "string") keyOf([path], by.key, by.file)
      else if (!legacyFiles.has(path)) legacyFiles.set(path, by)
    }
  }
  return {
    files: [...files],
    hooks: [...hooks],
    programs: [...programs],
    asks,
    tools,
    unsafe,
    commands,
    keys,
    remotes: [...remotes],
    legacy: legacyFiles,
  }
}

/**
 * The environment of each git call of the rule: the trusted folders of the
 * `PATH` (`trustedPath`), no system or global config, which belong to the
 * owner and not to the repository, and no prompt.
 */
function gitEnv(more: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: trustedPath(),
    HOME: process.env.HOME ?? "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
    ...more,
  }
}

const UTF8 = new TextDecoder("utf-8", { fatal: true })

/**
 * The output of one git call in the folder `folder`, or its error when git
 * fails or runs too long. The git is the owner's (`ownerTool`), as for each
 * other git call of the runner: one that an agent put on the `PATH` would
 * run as the runner.
 */
function git(
  folder: string,
  args: string[],
  more: Record<string, string> = {},
): { ok: true; out: string } | { ok: false; err: string } {
  try {
    const run = spawnSync(
      ownerTool("git"),
      ["-c", "core.fsmonitor=false", ...args],
      {
        cwd: folder,
        env: gitEnv(more),
        // A FIFO at a config path blocks the read. A check that waits longer
        // fails closed.
        timeout: 2_000,
        // The list of a large index is more than the 1MB default: 50k files
        // give about 3.5MB.
        maxBuffer: 256 * 1024 * 1024,
      },
    )
    // A path that is not valid UTF-8 fails the call: a lossy read would put
    // a stand-in in each bad byte, and the check would find nothing there.
    if (run.status === 0) return { ok: true, out: UTF8.decode(run.stdout) }
    return { ok: false, err: run.stderr?.toString("utf8") ?? "" }
  } catch {
    return { ok: false, err: "" }
  }
}

/**
 * The repository that git finds from a folder: `gitDir`, the git folder of
 * the work tree, `common`, the folder with the shared config and hooks, and
 * `top`, the root of the work tree, or null in a bare repository. Each is
 * absolute, as git names it.
 */
export type Repository = { top: string | null; gitDir: string; common: string }

/** The error of git when its search finds no repository. */
const NOT_FOUND =
  /^fatal: not a git repository \(or any (of the parent directories|parent up to mount point)/

/**
 * The repository that git finds from the folder `folder` (`Repository`), as
 * the agent's git does: git looks in the folder and in each folder above it,
 * and goes past a `.git` that is not a repository. "none" when git finds no
 * repository. Null when git fails, or when the folder is inside the git
 * folder of a work tree, where git runs with no work tree.
 */
export function findRepository(folder: string): Repository | "none" | null {
  const asked = [
    "rev-parse",
    "--path-format=absolute",
    "--is-bare-repository",
    "--is-inside-git-dir",
    "--git-dir",
    "--git-common-dir",
  ]
  // One call answers for a work tree. With no work tree (a bare repository,
  // or inside a git folder), `--show-toplevel` fails, and the call below
  // asks again without it.
  const one = git(folder, [...asked, "--show-toplevel"])
  if (one.ok) {
    const [bare, inside, gitDir, common, top] = one.out.split("\n")
    if (bare === "false" && inside === "false" && gitDir && common && top) {
      return { top, gitDir, common }
    }
  } else if (NOT_FOUND.test(one.err)) {
    return "none"
  }
  const found = git(folder, asked)
  if (!found.ok) {
    // Only the search that found nothing is "none": a `.git` file that names
    // a missing folder fails too, and another user could make that folder.
    return NOT_FOUND.test(found.err) ? "none" : null
  }
  const [bare, inside, gitDir, common] = found.out.split("\n")
  if (gitDir === undefined || common === undefined) return null
  if (gitDir === "" || common === "") return null
  if (bare === "true") return { top: null, gitDir, common }
  if (inside !== "false") return null
  const top = git(folder, ["rev-parse", "--show-toplevel"])
  if (!top.ok) return null
  const path = top.out.replace(/\n$/, "")
  return path === "" ? null : { top: path, gitDir, common }
}

/**
 * The value of `core.worktree` in the config of the git folder `common`, as
 * git reads it there, "" when the key is not set, or null when git fails.
 * The config of a linked worktree does not hold the `config.worktree` file
 * of the main work tree, so the call reads the common git folder itself.
 */
export function configWorkTree(common: string): string | null {
  const run = git(common, [
    "--git-dir=.",
    "config",
    "--default",
    "",
    "--get",
    "core.worktree",
  ])
  return run.ok ? run.out.replace(/\n$/, "") : null
}

/**
 * The submodule paths of the last read of each repository, by its work tree
 * and git folder, with the identity of the index that the read saw.
 */
const gitlinks = new Map<string, { index: string; paths: string[] }>()

/**
 * The identity of the index file in the git folder `gitDir`: its device,
 * inode, size, and change and modify times in ns. Git writes a new index
 * to a lock file and renames it over the old one, and any write in place
 * moves the change time, which no user can set. So the same identity means
 * the same index, and the same submodules. Null when there is no index.
 */
function indexIdentity(gitDir: string): string | null {
  try {
    const stat = statSync(join(gitDir, "index"), { bigint: true })
    if (!stat.isFile()) return null
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  } catch {
    return null
  }
}

/**
 * The paths of the submodules in the index of the repository whose git
 * folder is `gitDir`, relative to the root of its work tree `top`, or null
 * when git fails. A `git status` goes into each one that is there and runs
 * the monitor of its own config.
 *
 * The read lists every entry of the index: 50k files take about 20ms and
 * 3.5MB. The trust check runs at each turn, so an index that has not
 * changed since the last read gives the same paths again (`indexIdentity`).
 * The identity is read before git runs: an index that changes during the
 * read gets a new identity, so the next check reads it again.
 */
export function submodulePaths(top: string, gitDir: string): string[] | null {
  const key = `${top}\0${gitDir}`
  const index = indexIdentity(gitDir)
  const known = gitlinks.get(key)
  if (index !== null && known?.index === index) return [...known.paths]
  const run = git(top, ["ls-files", "--stage", "-z"], { GIT_DIR: gitDir })
  if (!run.ok) return null
  const paths = new Set<string>()
  for (const line of run.out.split("\0")) {
    const tab = line.indexOf("\t")
    if (line.startsWith("160000 ") && tab > 0) paths.add(line.slice(tab + 1))
  }
  const found = [...paths]
  if (index === null) gitlinks.delete(key)
  else gitlinks.set(key, { index, paths: found })
  return [...found]
}

/**
 * The text of the config of the repository whose git folder is `gitDir`,
 * with git run in the folder `folder`, or null when git fails. It reads only
 * the files of the repository (`gitEnv`). With `GIT_DIR`, git names each
 * file at an absolute path. `git config` runs no hook, and
 * `core.fsmonitor=false` keeps it from starting a monitor.
 */
export function readConfig(folder: string, gitDir: string): string | null {
  const run = git(
    folder,
    ["config", "--includes", "--show-origin", "--null", "--list"],
    { GIT_DIR: gitDir },
  )
  return run.ok ? run.out : null
}
