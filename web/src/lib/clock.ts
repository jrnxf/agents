import * as React from "react"

/**
 * One clock for each age of the thread list: one timer for the page, and
 * only the cells that read it draw again.
 */
const clock = (() => {
  const listeners = new Set<() => void>()
  let now = Date.now()
  let timer: ReturnType<typeof setInterval> | null = null
  const tick = () => {
    now = Date.now()
    for (const each of listeners) each()
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      if (timer === null) {
        // The time may be old when nothing listened for a while.
        now = Date.now()
        timer = setInterval(tick, 1000)
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && timer !== null) {
          clearInterval(timer)
          timer = null
        }
      }
    },
    now: () => now,
    tick,
  }
})()

/**
 * Reads the time now at once, for each listener of the clock: each cell
 * that reads it renders again. A view whose wake comes between two seconds
 * calls it, so the rows and the view change in the same frame.
 */
export function tickClock() {
  clock.tick()
}

const still = () => () => {}

/**
 * The time now, in ms. It changes once a second, or not at all while
 * `ticks` is false.
 */
export function useClock(ticks = true): number {
  return React.useSyncExternalStore(
    ticks ? clock.subscribe : still,
    clock.now,
    clock.now,
  )
}

/**
 * A value read from the time now, such as the age text of a row. The clock
 * reads it each second, and the cell draws again only when the value
 * changes: "18m" draws once a minute, not once a second. The value must
 * compare with `Object.is`, so it is a string, a number or a boolean.
 */
export function useClockValue<T extends string | number | boolean | null>(
  read: (now: number) => T,
  ticks = true,
): T {
  const get = () => read(clock.now())
  return React.useSyncExternalStore(ticks ? clock.subscribe : still, get, get)
}
