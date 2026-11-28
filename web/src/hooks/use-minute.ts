import * as React from "react"

/** A minute clock: the words "in 16h 38m" change once a minute. */
export function useMinute(): number {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}
