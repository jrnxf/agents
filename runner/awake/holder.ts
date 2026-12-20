// The holder does what the decision says. On hold it starts
// `caffeinate -i -w <pid of the runner>`, on let-go it stops that process.
// It holds at most one such process. With `-w`, caffeinate ends by itself
// when the runner ends, also after a crash.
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

/** The real process starter. */
export const spawnChild: Start = (argv) =>
  Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"] })

export function makeHolder(options: { start: Start; pid?: number }): Holder {
  const pid = options.pid ?? process.pid
  let child: Child | null = null

  return {
    apply(decision) {
      if (decision === "hold") {
        if (child) return
        const started = options.start(caffeinateArgv(pid))
        child = started
        // A caffeinate that ends by itself holds nothing, so the next hold
        // starts a new one.
        void started.exited.then(
          () => {
            if (child === started) child = null
          },
          () => {
            if (child === started) child = null
          },
        )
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
