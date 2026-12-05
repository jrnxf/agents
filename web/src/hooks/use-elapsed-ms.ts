import * as React from "react"

/**
 * The clock of the service less the clock of the browser, for the run on the
 * page (`RunView.clockOffsetMs`). The times of a run stream are times of the
 * service, so a clock that runs now counts to the browser time plus this.
 */
export const ClockOffsetContext = React.createContext(0)

/**
 * The milliseconds since `startedAt`, for the clock of a step that runs now.
 * `startedAt` is a time of the service. The stream sends no time while a step
 * is open, so the browser counts on, with the offset of its connection. Null
 * when the start is not known.
 */
export function useElapsedMs(startedAt: number | null): number | null {
  const offset = React.useContext(ClockOffsetContext)
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (startedAt === null) return
    const timer = setInterval(() => setNow(Date.now()), 100)
    return () => clearInterval(timer)
  }, [startedAt])
  return startedAt === null ? null : Math.max(0, now + offset - startedAt)
}
