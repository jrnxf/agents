import * as React from "react"

/**
 * The value, changed at most once per `intervalMs`. A change that comes
 * sooner waits for the end of the interval, and the newest value then shows,
 * so the last value always shows. An interval of 0 shows each value at once:
 * pass 0 for a final value, which must never wait (live run stability spec,
 * rule 3).
 */
export function useThrottledValue<T>(value: T, intervalMs: number): T {
  const [shown, setShown] = React.useState(value)
  const shownAt = React.useRef(0)

  React.useEffect(() => {
    if (intervalMs <= 0 || Object.is(value, shown)) return
    const show = () => {
      shownAt.current = Date.now()
      setShown(value)
    }
    const wait = shownAt.current + intervalMs - Date.now()
    if (wait <= 0) {
      show()
      return
    }
    const timer = setTimeout(show, wait)
    return () => clearTimeout(timer)
  }, [value, shown, intervalMs])

  return intervalMs <= 0 ? value : shown
}
