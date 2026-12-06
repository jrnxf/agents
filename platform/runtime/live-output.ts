// The live output of a running Bash call of `claude` in the sandbox (M4 8,
// E2). `claude` writes the output of each command into a file of its own.
// The command prefix of the image (sandbox/live-output) puts a link to that
// file in /work/logs/live/<id>.output, with the shell string of `claude` in
// <id>.command. While a Bash call is open, the follower reads the new bytes
// of these files about once a second, through a short process in the
// container, and gives them to the step of the call.
//
// The agent can write to the folder, so the follower trusts nothing in it.
// The process in the container runs as the user of the agent, so a link
// reads nothing that the agent cannot read. A time limit in the container
// ends a read that blocks, and the service takes a bounded number of bytes
// and files from each read.
//
// `claude` does not say which file is which call. The shell string holds the
// command of the call in a quoted form, so the follower matches the two by
// the command text (matchCall).

import type { RunContainer } from "./sandboxed"

/** The folder of the files of the command prefix in the container. */
export const LIVE_DIR = "/work/logs/live"

// The bytes of one file that one read takes at most. The UI keeps only the
// last 30,000 characters of a live output, so a read that is further behind
// skips to the last bytes.
const READ_BYTES = 65_536

// The id of a file: the start in nanoseconds, then the process id.
const fileId = /^(\d{1,20})-(\d{1,10})$/

// The new files that one read lists at most, and the files that the
// follower knows at most. The agent can make any number of files.
const NEW_FILES = 16
const MAX_FILES = 64

// The bytes that the service takes from one read at most. The reads of the
// open calls and of the new files fit under it.
const MAX_READ = 8 * 1024 * 1024

// The seconds after which the container ends a read, with all of its
// processes. A FIFO in the folder must not hold the process forever.
const READ_LIMIT_SEC = 8

// A file can start this much before the input of its call reaches the
// service, and its call can still take it.
const EARLY_MS = 2000

// One read of the folder. The arguments are `<id>:<offset>` for a file of a
// call (it prints `O <id> <start> <base64 of the new bytes>`), `<id>:skip`
// for a file the follower knows but does not read now, and `<id>:rm` for a
// file to delete. Then it prints `C <id> <base64 of the shell string>` for
// each file that no argument names, for at most NEW_FILES files. The PATH
// of the container starts in the volume, so each tool has its full path.
const script = `
cd ${LIVE_DIR} 2>/dev/null || exit 0
for a in "$@"; do
  id=\${a%%:*}
  v=\${a#*:}
  case $v in
    rm) /bin/rm -f -- "$id.command" "$id.output" ;;
    skip) ;;
    *)
      [ -f "$id.output" ] || continue
      size=$(/usr/bin/stat -L -c %s -- "$id.output") || continue
      start=$v
      [ $((size - start)) -gt ${READ_BYTES} ] && start=$((size - ${READ_BYTES}))
      [ "$size" -gt "$start" ] || continue
      printf 'O %s %s ' "$id" "$start"
      /usr/bin/tail -c +$((start + 1)) -- "$id.output" | /usr/bin/head -c ${READ_BYTES} | /usr/bin/base64 -w0
      echo
      ;;
  esac
done
n=0
for f in *.command; do
  [ -f "$f" ] || continue
  id=\${f%.command}
  case " $* " in *" $id:"*) continue ;; esac
  # Only an id that fileId takes, so a file the service never reads takes
  # no place of the NEW_FILES.
  case $id in *[!0-9-]*) continue ;; esac
  p=\${id%%-*}
  q=\${id#*-}
  case $q in "" | *-*) continue ;; esac
  [ -n "$p" ] && [ \${#p} -le 20 ] && [ \${#q} -le 10 ] || continue
  [ $n -lt ${NEW_FILES} ] || break
  n=$((n + 1))
  printf 'C %s ' "$id"
  /usr/bin/head -c ${READ_BYTES} -- "$f" | /usr/bin/base64 -w0
  echo
done
`

/**
 * The text of a shell string with its quotes taken out: '...', "...",
 * $'...' and a backslash outside quotes. It needs to find a command in the
 * string, not to parse it, so it never fails.
 */
export function unquoteShell(text: string): string {
  const escapes: Record<string, string> = {
    n: "\n",
    t: "\t",
    r: "\r",
    a: "\x07",
    b: "\b",
    e: "\x1b",
    f: "\f",
    v: "\v",
  }
  let out = ""
  let i = 0
  while (i < text.length) {
    const c = text[i] ?? ""
    if (c === "'") {
      const end = text.indexOf("'", i + 1)
      out += text.slice(i + 1, end === -1 ? undefined : end)
      i = end === -1 ? text.length : end + 1
    } else if (c === "$" && text[i + 1] === "'") {
      i += 2
      while (i < text.length && text[i] !== "'") {
        const next = text[i + 1] ?? ""
        if (text[i] === "\\" && i + 1 < text.length) {
          out += escapes[next] ?? next
          i += 2
        } else {
          out += text[i]
          i += 1
        }
      }
      i += 1
    } else if (c === '"') {
      i += 1
      while (i < text.length && text[i] !== '"') {
        const next = text[i + 1] ?? ""
        if (text[i] === "\\" && '$`"\\\n'.includes(next) && next !== "") {
          out += next
          i += 2
        } else {
          out += text[i]
          i += 1
        }
      }
      i += 1
    } else if (c === "\\" && i + 1 < text.length) {
      out += text[i + 1]
      i += 2
    } else {
      out += c
      i += 1
    }
  }
  return out
}

/**
 * The command of a shell string of `claude`: the word after `eval `, with
 * its quotes out. `claude` gives the prefix `... && eval '<command>' <
 * /dev/null && pwd -P >| <file>`. Undefined when the string has no such
 * word.
 */
export function evalCommand(shell: string): string | undefined {
  const at = shell.indexOf(" eval ")
  if (at === -1) return undefined
  let i = at + " eval ".length
  const start = i
  while (i < shell.length && !/\s/.test(shell[i] ?? "")) {
    const c = shell[i]
    if (c === "'") {
      const end = shell.indexOf("'", i + 1)
      i = end === -1 ? shell.length : end + 1
    } else if (c === "$" && shell[i + 1] === "'") {
      i += 2
      while (i < shell.length && shell[i] !== "'")
        i += shell[i] === "\\" ? 2 : 1
      i += 1
    } else if (c === '"') {
      i += 1
      while (i < shell.length && shell[i] !== '"')
        i += shell[i] === "\\" ? 2 : 1
      i += 1
    } else {
      i += c === "\\" ? 2 : 1
    }
  }
  return i > start ? unquoteShell(shell.slice(start, i)) : undefined
}

/** An open Bash call that has no file yet. */
export type OpenCall = { toolUseId: string; command: string; at: number }

/**
 * The call of a file, from the shell string that `claude` gave the prefix.
 * The command of the string (evalCommand) is the text to match: the whole
 * string holds more, such as `pwd -P`. The oldest open call whose command is
 * that text takes the file. Else the oldest open call whose command is in
 * that text, with its quotes out once or twice. With no match and `alone`
 * set, the one open call. Else undefined.
 */
export function matchCall(
  shell: string,
  calls: readonly OpenCall[],
  mode: "exact" | "loose" | "alone" = "loose",
): string | undefined {
  const forms = commandForms(shell)
  const oldest = (match: (call: OpenCall) => boolean) =>
    calls
      .filter((call) => call.command !== "" && match(call))
      .toSorted((a, b) => a.at - b.at)[0]
  const found =
    oldest((call) => forms.includes(call.command)) ??
    (mode === "exact"
      ? undefined
      : oldest((call) => forms.some((form) => form.includes(call.command))))
  if (found !== undefined) return found.toolUseId
  return mode === "alone" && calls.length === 1
    ? calls[0]?.toolUseId
    : undefined
}

/** The forms of the command of a shell string, with its quotes out zero, one and two times. */
function commandForms(shell: string): string[] {
  const text = evalCommand(shell) ?? shell
  const once = unquoteShell(text)
  return [text, once, unquoteShell(once)]
}

export type LiveOutputFollower = {
  /** A Bash call whose input came. */
  start(toolUseId: string, command: string): void
  /** A call that has its result. Its files go. */
  end(toolUseId: string): void
  /** The end of the stream. The follower reads nothing more. */
  close(): void
}

type Call = OpenCall & { file?: string; endedAt?: number }
type File = {
  shell: string
  /** When the command started, from the id of its file. */
  startedMs: number
  /** Polls with no call for it. */
  misses: number
  toolUseId?: string
  offset: number
  decoder: TextDecoder
  /** True from a skip until the next text that goes out. */
  cut?: boolean
}

export function createLiveOutputFollower(deps: {
  attach: RunContainer["attach"]
  /**
   * New text of the output of an open call. `cut` is true when the follower
   * skipped bytes to catch up: the text before this one is gone, and this
   * text replaces it.
   */
  onOutput: (toolUseId: string, text: string, cut: boolean) => void
  now?: () => number
  intervalMs?: number
}): LiveOutputFollower {
  const now = deps.now ?? Date.now
  const intervalMs = deps.intervalMs ?? 1000
  const startedAt = now()
  const calls = new Map<string, Call>()
  const files = new Map<string, File>()
  const toRemove = new Set<string>()
  // The files that went, so a file that shows up again goes at once.
  const gone = new Set<string>()
  // The calls that ended, so a file of one that the follower saw only
  // after its end does not go to the next call with the same command.
  const ended: Call[] = []
  let closed = false
  let running = false
  let wake: (() => void) | null = null
  // The read that runs now, which close() stops.
  let reading: (() => void) | null = null

  function kick(): void {
    if (closed) return
    if (wake !== null) {
      wake()
      wake = null
    }
    if (!running) {
      running = true
      void loop().finally(() => {
        running = false
        // A call can start while the last poll of the loop runs, after its
        // check of calls.size, so look again before the follower stops.
        if (!closed && (calls.size > 0 || toRemove.size > 0)) kick()
      })
    }
  }

  async function loop(): Promise<void> {
    while (!closed && (calls.size > 0 || toRemove.size > 0)) {
      await poll()
      // A poll can drop files again, so a loop with no open call also waits:
      // else the sandbox could make it read the folder with no pause.
      if (closed || (calls.size === 0 && toRemove.size === 0)) continue
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, intervalMs)
        wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
      wake = null
    }
  }

  async function poll(): Promise<void> {
    const args = [...toRemove].map((id) => `${id}:rm`)
    toRemove.clear()
    for (const [id, file] of files) {
      args.push(
        file.toolUseId === undefined ? `${id}:skip` : `${id}:${file.offset}`,
      )
    }
    const output = await read(args)
    for (const line of output.split("\n")) {
      const [kind, id = "", ...rest] = line.split(" ")
      if (!fileId.test(id)) continue
      if (kind === "C" && !files.has(id)) found(id, rest[0] ?? "")
      if (kind === "O") grew(id, Number(rest[0]), rest[1] ?? "")
    }
    assign()
  }

  function found(id: string, encoded: string): void {
    const ms = Number((fileId.exec(id)?.[1] ?? "0").slice(0, -6))
    const shell = Buffer.from(encoded, "base64").toString("utf8")
    // A file from before this stream, or of a call that ended, is old. An
    // open call with the same command can own the file, so it is not old.
    const forms = commandForms(shell)
    const open = [...calls.values()].some((call) =>
      forms.includes(call.command),
    )
    const old =
      gone.has(id) ||
      ms < startedAt - 5000 ||
      (!open &&
        ended.some(
          (call) =>
            call.file === undefined &&
            ms >= call.at - EARLY_MS &&
            ms <= (call.endedAt ?? 0) &&
            forms.includes(call.command),
        ))
    if (old) {
      drop(id)
      return
    }
    // Past the limit, a new file waits for a later read. A file with no
    // call goes after ten reads, which makes room.
    if (files.size >= MAX_FILES) return
    files.set(id, {
      shell,
      startedMs: ms,
      misses: 0,
      offset: 0,
      decoder: new TextDecoder("utf-8"),
    })
  }

  function drop(id: string): void {
    files.delete(id)
    toRemove.add(id)
    gone.add(id)
    if (gone.size > 1024) gone.delete(gone.values().next().value ?? "")
  }

  function grew(id: string, start: number, encoded: string): void {
    const file = files.get(id)
    if (file?.toolUseId === undefined || !Number.isSafeInteger(start)) return
    let bytes = Buffer.from(encoded, "base64")
    const skipped = start !== file.offset
    file.offset = start + bytes.length
    // A skip to the last bytes starts the text again at a character start.
    // It cuts as the cap of the live output does: the first line can be
    // part of a line, and the page leaves that line out.
    if (skipped) {
      file.cut = true
      file.decoder = new TextDecoder("utf-8")
      let first = 0
      while (first < bytes.length && (bytes[first] ?? 0) >> 6 === 0b10) first++
      bytes = bytes.subarray(first)
    }
    const text = file.decoder.decode(bytes, { stream: true })
    if (text === "") return
    deps.onOutput(file.toolUseId, text, file.cut === true)
    file.cut = false
  }

  // Gives each new file its call. A file whose call is not open yet waits:
  // the input of the call can reach the service after the command starts.
  // Only a call that started before the command, or at most EARLY_MS after
  // it, can take the file. After two polls, the one such call takes it. After
  // ten, it goes.
  function assign(): void {
    const pending = [...files].filter(
      ([, file]) => file.toolUseId === undefined,
    )
    for (const [id, file] of pending.toSorted(([a], [b]) => (a < b ? -1 : 1))) {
      const open = [...calls.values()].filter(
        (call) =>
          call.file === undefined && file.startedMs >= call.at - EARLY_MS,
      )
      // The call of the same command can come a poll late, so a command
      // that only holds the command of a call waits one poll for it.
      const toolUseId = matchCall(
        file.shell,
        open,
        file.misses >= 2 ? "alone" : file.misses >= 1 ? "loose" : "exact",
      )
      const call = toolUseId === undefined ? undefined : calls.get(toolUseId)
      if (call !== undefined) {
        call.file = id
        file.toolUseId = call.toolUseId
      } else if (++file.misses >= 10) {
        drop(id)
      }
    }
  }

  function read(args: string[]): Promise<string> {
    return new Promise((resolve) => {
      let child: ReturnType<RunContainer["attach"]>
      try {
        // A kill of the podman client does not end the process in the
        // container, so the container has its own limit. timeout kills the
        // process group, with a `cat` of a FIFO in it.
        child = deps.attach(
          [
            "/usr/bin/timeout",
            "-s",
            "KILL",
            String(READ_LIMIT_SEC),
            "/bin/sh",
            "-c",
            script,
            "live-output",
            ...args,
          ],
          { env: {}, cwd: "/" },
        )
      } catch {
        resolve("")
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      let done = false
      const finish = () => {
        if (done) return
        done = true
        reading = null
        clearTimeout(timer)
        const text = Buffer.concat(chunks).toString("utf8")
        // A read cut at MAX_READ keeps its whole lines only.
        resolve(
          size > MAX_READ ? text.slice(0, text.lastIndexOf("\n") + 1) : text,
        )
      }
      const stop = () => {
        child.kill("SIGKILL")
        finish()
      }
      reading = stop
      // A container that hangs must not stop the follower.
      const timer = setTimeout(stop, (READ_LIMIT_SEC + 2) * 1000)
      child.stdout.on("data", (chunk: Buffer) => {
        if (done) return
        size += chunk.length
        chunks.push(chunk)
        if (size > MAX_READ) stop()
      })
      child.stdout.on("end", finish)
      child.on("error", finish)
      child.stdin.end()
    })
  }

  return {
    start(toolUseId, command) {
      if (closed || calls.has(toolUseId)) return
      calls.set(toolUseId, { toolUseId, command, at: now() })
      kick()
    },
    end(toolUseId) {
      const call = calls.get(toolUseId)
      if (call === undefined) return
      calls.delete(toolUseId)
      call.endedAt = now()
      ended.push(call)
      if (ended.length > 32) ended.shift()
      // A short command can end before a poll gives its file a call. An
      // open call with the same command can own such a file, so it stays.
      const twin = [...calls.values()].some((c) => c.command === call.command)
      for (const [id, file] of files) {
        const mine =
          id === call.file ||
          (!twin &&
            file.toolUseId === undefined &&
            commandForms(file.shell).includes(call.command))
        if (mine) drop(id)
      }
      kick()
    },
    close() {
      closed = true
      wake?.()
      reading?.()
    },
  }
}
