const minuteMs = 60 * 1000
const hourMs = 60 * minuteMs
const dayMs = 24 * hourMs

/** A span of time, as `12s`, `18m`, `5h` or `2d`. A negative span is `0s`. */
export function shortDuration(ms: number): string {
  const span = Math.max(0, ms)
  if (span < minuteMs) return `${Math.floor(span / 1000)}s`
  if (span < hourMs) return `${Math.floor(span / minuteMs)}m`
  if (span < dayMs) return `${Math.floor(span / hourMs)}h`
  return `${Math.floor(span / dayMs)}d`
}
