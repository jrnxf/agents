import * as React from "react"

/**
 * The value, changed at most once per `intervalMs`, counted from the mount.
 * A change that comes sooner waits for the end of the interval, and the
 * newest value then shows, so the last value always shows. An interval of 0
 * shows each value at once: pass 0 for a final value, which must never wait
 * (live run stability spec, rule 3). Values compare with `Object.is`, so pass
 * a memoized object for a group of values that must change together.
 */
export function useThrottledValue<T>(value: T, intervalMs: number): T {
  const [shown, setShown] = React.useState(value)
  const shownAt = React.useRef<number | null>(null)

  React.useEffect(() => {
    shownAt.current ??= Date.now()
  }, [])

  React.useEffect(() => {
    if (Object.is(value, shown)) return
    const show = () => {
      shownAt.current = Date.now()
      setShown(value)
    }
    // With no interval the value shows at once below. The state follows, so
    // a later interval starts from the value on the screen.
    const wait =
      intervalMs <= 0 ? 0 : (shownAt.current ?? 0) + intervalMs - Date.now()
    if (wait <= 0) {
      show()
      return
    }
    const timer = setTimeout(show, wait)
    return () => clearTimeout(timer)
  }, [value, shown, intervalMs])

  return intervalMs <= 0 ? value : shown
}
