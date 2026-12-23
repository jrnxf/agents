// The watch of the power source. It reads `pmset -g pslog`, which macOS
// drives with IOPSNotificationCreateRunLoopSource: it prints the source once
// at start and again at each change, with no poll.
import { systemTool } from "../system/tools"

import type { PowerSource } from "./decide"
import type { Child } from "./holder"

/** Calls `onChange` with the source at start and at each change. */
export type ReadPower = (onChange: (source: PowerSource) => void) => {
  stop(): void
}

/** A process with a stdout stream. A Bun `Subprocess` with a piped stdout fits. */
export type StreamChild = Child & {
  readonly stdout: ReadableStream<Uint8Array>
}

export type StartStream = (argv: string[]) => StreamChild

const SOURCE_LINE = /Now drawing from '([^']+)'/

/**
 * The source of one line of pmset, or null for a line without one. Only
 * 'AC Power' is power: 'Battery Power' and 'UPS Power' drain a battery.
 */
export function parseSource(line: string): PowerSource | null {
  const match = SOURCE_LINE.exec(line)
  if (!match) return null
  return match[1] === "AC Power" ? "power" : "battery"
}

// pmset writes only at a change of source, so it sees a closed stdout only
// then. Bun does not kill its children at exit. So a small sh starts pmset
// and waits on it. A reader in the background reads the stdin of sh, which
// the runner holds open. When the runner ends, also by a crash, `read` gets
// EOF and the reader kills pmset. When pmset ends by itself, sh ends too, so
// the stream ends and the watch starts pmset again.
// - The reader writes to /dev/null, so it does not hold the stdout pipe open.
// - `<&0` keeps the stdin of sh: a background list gets /dev/null otherwise.
// - The traps must be in single quotes: in double quotes, $p expands when the
//   trap is set, before p exists, and the trap kills nothing.
const WRAP = `"$@" & p=$!; { read _; kill "$p" 2>/dev/null; } <&0 >/dev/null 2>&1 & r=$!; trap 'kill "$p" "$r" 2>/dev/null' EXIT; trap 'exit 0' TERM INT HUP; wait "$p"`

// The program comes from the system folders, not from the PATH of the shell.
const spawnStream: StartStream = ([name = "", ...args]) =>
  Bun.spawn(["/bin/sh", "-c", WRAP, "sh", systemTool(name), ...args], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })

/** A pmset that ends by itself starts again after this many ms. */
const RESTART_MS = 1000

export function pmsetPower(start: StartStream = spawnStream): ReadPower {
  return (onChange) => {
    let stopped = false
    let child: StreamChild | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    const run = () => {
      timer = null
      if (stopped) return
      let current: StreamChild
      try {
        current = start(["pmset", "-g", "pslog"])
      } catch {
        // A failed spawn (a missing pmset, a process limit) must not end the
        // runner. The source stays as it was, and the watch tries again.
        timer = setTimeout(run, RESTART_MS)
        return
      }
      child = current
      void (async () => {
        const decoder = new TextDecoder()
        let rest = ""
        try {
          for await (const chunk of current.stdout) {
            rest += decoder.decode(chunk, { stream: true })
            const lines = rest.split("\n")
            rest = lines.pop() ?? ""
            for (const line of lines) {
              const source = parseSource(line)
              if (source && !stopped) onChange(source)
            }
          }
        } catch {
          // The stream ends when the process is killed.
        }
        await current.exited.catch(() => undefined)
        if (stopped || child !== current) return
        child = null
        timer = setTimeout(run, RESTART_MS)
      })()
    }

    run()
    return {
      stop() {
        stopped = true
        if (timer) clearTimeout(timer)
        child?.kill()
        child = null
      },
    }
  }
}
