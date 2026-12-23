// The liveness of the line of the runner to the hub (hub copy spec 5.3).
// Each number of that section lives here, and only here. No data gives the
// numbers 20s, 45s and 60s: a test with a fake clock guards each one
// (`liveness.test.ts`).
//
// A Mac sleeps, and a socket that died in a sleep gives no close event. So
// the runner sends a `ping` frame each 20s, and closes a line that gave no
// frame for 45s. A timer each 5s finds a wake: macOS stops the timers in a
// sleep, while the wall clock goes on. A tick that comes 15s late means that
// the Mac slept, and the runner then connects again at once.

/** The runner sends a `ping` frame this often on an open line. */
export const PING_EVERY_MS = 20_000
/** A line that gave no frame for this long is dead: the runner terminates it. */
export const SILENT_LIMIT_MS = 45_000
/** The period of the timer that finds a wake. */
export const WAKE_TICK_MS = 5_000
/** A tick this much later than its period means that the Mac slept. */
export const WAKE_GAP_MS = 15_000
/** The first wait of the backoff. */
export const BACKOFF_FIRST_MS = 1_000
/** The longest wait of the backoff. */
export const BACKOFF_MAX_MS = 60_000
/** A line that stays open this long, from its `welcome`, resets the backoff. */
export const BACKOFF_RESET_MS = 60_000
/** The runner sends a `machine` frame this often (hub copy spec 5.12). */
export const MACHINE_EVERY_MS = 60_000

/** The clock and the timers of the line. A test gives fake ones. */
export type Timers = {
  /** The wall clock, in ms since the epoch. */
  now(): number
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  setInterval(run: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
  /** A number from 0 up to 1, for the jitter of the backoff. */
  random(): number
}

export const systemTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as Timer),
  setInterval: (run, ms) => setInterval(run, ms),
  clearInterval: (handle) => clearInterval(handle as Timer),
  random: () => Math.random(),
}

/**
 * The wait before try number `attempt` (0 for the first try after a drop):
 * 1s, then double, at most 60s, with full jitter.
 */
export function backoffDelay(attempt: number, random: number): number {
  const cap = Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** attempt)
  return Math.floor(random * cap)
}

export type Backoff = {
  /** A line got its `welcome` at this time. */
  opened(at: number): void
  /** The line closed at this time. A line open for 60s resets the backoff. */
  closed(at: number): void
  /** The wait before the next try. Each call counts one try. */
  next(random: number): number
}

export function makeBackoff(): Backoff {
  let attempt = 0
  let openedAt: number | null = null
  return {
    opened(at) {
      openedAt = at
    },
    closed(at) {
      if (openedAt !== null && at - openedAt >= BACKOFF_RESET_MS) attempt = 0
      openedAt = null
    },
    next(random) {
      const delay = backoffDelay(attempt, random)
      attempt++
      return delay
    },
  }
}

export type LineWatch = {
  /** A frame came on a line that got its `welcome`, or the `welcome` itself. */
  heard(): void
  stop(): void
}

/**
 * Watches one open line: `ping` each 20s, and `silent` once no frame came
 * for 45s. The 45s count from the connect, so a line with no good
 * `welcome` in 45s is silent too. The ping goes on a timer, so a line that
 * hears frames still sends its own: the hub keeps a line alive only when
 * the runner speaks.
 */
export function watchLine(
  timers: Timers,
  on: { ping(): void; silent(): void },
): LineWatch {
  let silence = timers.setTimeout(on.silent, SILENT_LIMIT_MS)
  const ping = timers.setInterval(on.ping, PING_EVERY_MS)
  let stopped = false
  return {
    heard() {
      if (stopped) return
      timers.clearTimeout(silence)
      silence = timers.setTimeout(on.silent, SILENT_LIMIT_MS)
    },
    stop() {
      stopped = true
      timers.clearTimeout(silence)
      timers.clearInterval(ping)
    },
  }
}

/**
 * Calls `onWake` after each sleep of the Mac: a tick of the 5s timer that
 * comes 15s or more after its time by the wall clock. Gives back the stop.
 */
export function watchWake(timers: Timers, onWake: () => void): () => void {
  let last = timers.now()
  const tick = timers.setInterval(() => {
    const at = timers.now()
    const late = at - last - WAKE_TICK_MS
    last = at
    if (late >= WAKE_GAP_MS) onWake()
  }, WAKE_TICK_MS)
  return () => timers.clearInterval(tick)
}
