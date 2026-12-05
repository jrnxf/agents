import * as React from "react"

/**
 * The milliseconds since `startedAt`, for the clock of a step that runs now.
 * The stream sends no time while a step is open, so the browser counts from
 * the start of the step. Null when the start is not known.
 */
export function useElapsedMs(startedAt: number | null): number | null {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (startedAt === null) return
    const timer = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(timer)
  }, [startedAt])
  return startedAt === null ? null : Math.max(0, now - startedAt)
}
