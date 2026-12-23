// The holder does what the decision says. On hold it starts
// `caffeinate -i -w <pid of the runner>`, on let-go it stops that process.
// It holds at most one such process. With `-w`, caffeinate ends by itself
// when the runner ends, also after a crash.
import { systemTool } from "../system/tools"

import type { Decision } from "./decide"

/** A process that the holder started. A Bun `Subprocess` fits. */
export type Child = {
  kill(): void
  readonly exited: Promise<unknown>
}

/** Starts a process from its argv. */
export type Start = (argv: string[]) => Child

export type Holder = {
  apply(decision: Decision): void
  /** True while the holder has a live caffeinate process. */
  readonly holding: boolean
}

export function caffeinateArgv(pid: number): string[] {
  return ["caffeinate", "-i", "-w", String(pid)]
}

/** The real process starter. The program comes from the system folders. */
export const spawnChild: Start = ([name = "", ...args]) =>
  Bun.spawn([systemTool(name), ...args], {
    stdio: ["ignore", "ignore", "ignore"],
  })

/** A caffeinate that ends sooner than this after its start waits this long before the next start. */
const RESTART_MS = 1000

export function makeHolder(options: {
  start: Start
  pid?: number
  /** Called when a caffeinate ends by itself, so the caller can hold again. */
  onLost?: () => void
}): Holder {
  const pid = options.pid ?? process.pid
  let child: Child | null = null

  return {
    apply(decision) {
      if (decision === "hold") {
        if (child) return
        let started: Child
        try {
          started = options.start(caffeinateArgv(pid))
        } catch {
          // A failed spawn must not fail a turn. The next change tries again.
          return
        }
        child = started
        const at = Date.now()
        // A caffeinate that ends by itself (killed from outside) holds
        // nothing. Tell the caller, so a long turn holds again. A caffeinate
        // that dies at once waits first, so it cannot spin.
        const lost = () => {
          if (child !== started) return
          child = null
          const onLost = options.onLost
          if (!onLost) return
          if (Date.now() - at < RESTART_MS) setTimeout(onLost, RESTART_MS)
          else onLost()
        }
        void started.exited.then(lost, lost)
        return
      }
      if (!child) return
      const stopped = child
      child = null
      stopped.kill()
    },
    get holding() {
      return child !== null
    },
  }
}
