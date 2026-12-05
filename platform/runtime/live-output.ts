// The live output of a running Bash call of `claude` in the sandbox (M4 8,
// E2). The command prefix of the image (sandbox/live-output) copies the
// output of each command to /work/logs/live/<id>.output, with the shell
// string of `claude` in <id>.command. While a Bash call is open, the
// follower reads the new bytes of these files about once a second, through
// a short process in the container, and gives them to the step of the call.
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

// One read of the folder. The arguments are `<id>:<offset>` for a file of a
// call (it prints `O <id> <start> <base64 of the new bytes>`), `<id>:skip`
// for a file the follower knows but does not read now, and `<id>:rm` for a
// file to delete. Then it prints `C <id> <base64 of the shell string>` for
// each file that no argument names. The PATH of the container starts in the
// volume, so each tool has its full path.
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
      size=$(/usr/bin/stat -c %s -- "$id.output")
      start=$v
      [ $((size - start)) -gt ${READ_BYTES} ] && start=$((size - ${READ_BYTES}))
      [ "$size" -gt "$start" ] || continue
      printf 'O %s %s ' "$id" "$start"
      /usr/bin/tail -c +$((start + 1)) -- "$id.output" | /usr/bin/head -c ${READ_BYTES} | /usr/bin/base64 -w0
      echo
      ;;
  esac
done
for f in *.command; do
  [ -f "$f" ] || continue
  id=\${f%.command}
  case " $* " in *" $id:"*) continue ;; esac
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

/** An open Bash call that has no file yet. */
export type OpenCall = { toolUseId: string; command: string; at: number }

/**
 * The call of a file, from the shell string that `claude` gave the prefix:
 * the oldest open call whose command is in the string, with its quotes out
 * once or twice. With no match and `alone` set, the one open call. Else
 * undefined.
 */
export function matchCall(
  shell: string,
  calls: readonly OpenCall[],
  alone = false
): string | undefined {
  const once = unquoteShell(shell)
  const forms = [shell, once, unquoteShell(once)]
  const found = calls
    .filter(
      (call) =>
        call.command !== "" && forms.some((form) => form.includes(call.command))
    )
    .sort((a, b) => a.at - b.at)[0]
  if (found !== undefined) return found.toolUseId
  return alone && calls.length === 1 ? calls[0]?.toolUseId : undefined
}

export type LiveOutputFollower = {
  /** A Bash call whose input came. */
  start(toolUseId: string, command: string): void
  /** A call that has its result. Its files go. */
  end(toolUseId: string): void
  /** The end of the stream. The follower reads nothing more. */
  close(): void
}

type Call = OpenCall & { file?: string }
type File = {
  shell: string
  /** When the command started, from the id of its file. */
  startedMs: number
  /** Polls with no call for it. */
  misses: number
  toolUseId?: string
  offset: number
  decoder: TextDecoder
}

export function createLiveOutputFollower(deps: {
  attach: RunContainer["attach"]
  /** New text of the output of an open call. */
  onOutput: (toolUseId: string, text: string) => void
  now?: () => number
  intervalMs?: number
}): LiveOutputFollower {
  const now = deps.now ?? Date.now
  const intervalMs = deps.intervalMs ?? 1000
  const startedAt = now()
  const calls = new Map<string, Call>()
  const files = new Map<string, File>()
  const toRemove = new Set<string>()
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
      })
    }
  }

  async function loop(): Promise<void> {
    while (!closed && (calls.size > 0 || toRemove.size > 0)) {
      await poll()
      if (closed || calls.size === 0) continue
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
        file.toolUseId === undefined ? `${id}:skip` : `${id}:${file.offset}`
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
    // A file from before this stream is of a call that ended.
    const ms = Number((fileId.exec(id)?.[1] ?? "0").slice(0, -6))
    if (ms < startedAt - 5000) {
      toRemove.add(id)
      return
    }
    files.set(id, {
      shell: Buffer.from(encoded, "base64").toString("utf8"),
      startedMs: ms,
      misses: 0,
      offset: 0,
      decoder: new TextDecoder("utf-8"),
    })
  }

  function grew(id: string, start: number, encoded: string): void {
    const file = files.get(id)
    if (file?.toolUseId === undefined || !Number.isSafeInteger(start)) return
    const bytes = Buffer.from(encoded, "base64")
    // A skip to the last bytes starts the text again, at a line end.
    if (start !== file.offset) file.decoder = new TextDecoder("utf-8")
    file.offset = start + bytes.length
    const text = file.decoder.decode(bytes, { stream: true })
    if (text !== "") deps.onOutput(file.toolUseId, text)
  }

  // Gives each new file its call. A file whose call is not open yet waits:
  // the input of the call can reach the service after the command starts.
  // After two polls, the one open call takes it, if the command started
  // after that call. After ten, it goes.
  function assign(): void {
    const pending = [...files].filter(
      ([, file]) => file.toolUseId === undefined
    )
    for (const [id, file] of pending.sort(([a], [b]) => (a < b ? -1 : 1))) {
      const open = [...calls.values()].filter((call) => call.file === undefined)
      const recent = open.filter((call) => file.startedMs >= call.at - 1000)
      const toolUseId =
        matchCall(file.shell, open) ??
        (file.misses >= 2 ? matchCall(file.shell, recent, true) : undefined)
      const call = toolUseId === undefined ? undefined : calls.get(toolUseId)
      if (call !== undefined) {
        call.file = id
        file.toolUseId = call.toolUseId
      } else if (++file.misses >= 10) {
        files.delete(id)
        toRemove.add(id)
      }
    }
  }

  function read(args: string[]): Promise<string> {
    return new Promise((resolve) => {
      let child: ReturnType<RunContainer["attach"]>
      try {
        child = deps.attach(["/bin/sh", "-c", script, "live-output", ...args], {
          env: {},
          cwd: "/",
        })
      } catch {
        resolve("")
        return
      }
      const chunks: Buffer[] = []
      let done = false
      const finish = () => {
        if (done) return
        done = true
        reading = null
        clearTimeout(timer)
        resolve(Buffer.concat(chunks).toString("utf8"))
      }
      const stop = () => {
        child.kill("SIGKILL")
        finish()
      }
      reading = stop
      // A container that hangs must not stop the follower.
      const timer = setTimeout(stop, 10_000)
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk))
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
      // A short command can end before a poll gives its file a call.
      for (const [id, file] of files) {
        const mine =
          id === call.file ||
          (file.toolUseId === undefined &&
            matchCall(file.shell, [call]) !== undefined)
        if (mine) {
          files.delete(id)
          toRemove.add(id)
        }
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
