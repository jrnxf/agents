import * as React from "react"

/**
 * One clock for each age of the thread list: one timer for the page, and
 * only the cells that read it draw again.
 */
const clock = (() => {
  const listeners = new Set<() => void>()
  let now = Date.now()
  let timer: ReturnType<typeof setInterval> | null = null
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      timer ??= setInterval(() => {
        now = Date.now()
        for (const each of listeners) each()
      }, 1000)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && timer !== null) {
          clearInterval(timer)
          timer = null
        }
      }
    },
    now: () => now,
  }
})()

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
