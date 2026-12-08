const UNITS: [seconds: number, unit: string][] = [
  [86_400, "d"],
  [3600, "h"],
  [60, "m"],
  [1, "s"],
]

/**
 * A duration in whole seconds, in the short form of the UI: "5s", "1m 30s",
 * "18m", "1h 5m", "2d 3h". It shows the two largest units, with no zero pad
 * and no zero second part.
 */
export function formatDuration(secs: number): string {
  let rest = Math.max(0, Math.round(secs))
  const parts = UNITS.map(([size, unit]) => {
    const count = Math.floor(rest / size)
    rest -= count * size
    return { count, unit }
  })
  const first = parts.findIndex((part) => part.count > 0)
  if (first === -1) return "0s"
  return parts
    .slice(first, first + 2)
    .filter((part, index) => index === 0 || part.count > 0)
    .map((part) => `${part.count}${part.unit}`)
    .join(" ")
}
