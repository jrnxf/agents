// The watch of the power source. It reads `pmset -g pslog`, which macOS
// drives with IOPSNotificationCreateRunLoopSource: it prints the source once
// at start and again at each change, with no poll.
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

const spawnStream: StartStream = (argv) =>
  Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore" })

/** A pmset that ends by itself starts again after this many ms. */
const RESTART_MS = 1000

export function pmsetPower(start: StartStream = spawnStream): ReadPower {
  return (onChange) => {
    let stopped = false
    let child: StreamChild | null = null
    let timer: ReturnType<typeof setTimeout> | null = null

    const run = () => {
      const current = start(["pmset", "-g", "pslog"])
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
