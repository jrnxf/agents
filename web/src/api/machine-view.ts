// What the Machine screen shows, from GET /api/machine: sizes in words and
// the paths of the 24 h sparklines.
import type {
  ApiMachineSample,
  MachineResponse,
} from "@platform/http/api-types"

/** A size in words: "5.1 GiB", "184 MiB". */
export function formatBytes(bytes: number): string {
  const units = [
    ["GiB", 1024 ** 3],
    ["MiB", 1024 ** 2],
  ] as const
  for (const [name, size] of units) {
    if (bytes >= size) {
      const value = bytes / size
      return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${name}`
    }
  }
  return `${Math.round(bytes / 1024)} KiB`
}

/** The two largest units: "4h 17m", "2d 3h", "12m", "40s". */
export function uptimeWords(seconds: number): string {
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m`
  return `${Math.floor(seconds)}s`
}

/** How old the data is: "4 s ago", "2 min ago". */
export function agoWords(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60
    ? `${seconds} s ago`
    : `${Math.floor(seconds / 60)} min ago`
}

/** The free share of the disk. Under 10 percent free the disk is low. */
export function diskState(disk: NonNullable<MachineResponse["disk"]>) {
  const percent = Math.round((disk.freeBytes / disk.totalBytes) * 100)
  return { percent, low: percent < 10 }
}

type SparkOptions = {
  /** The end of the window, in ms. The start is `windowMs` before it. */
  endMs: number
  windowMs: number
  /** Count the zero as the bottom of the box, for a load or a count. */
  zero?: boolean
  /** A gap between two samples over this limit breaks the line. */
  gapMs?: number
}

const f = (n: number) => n.toFixed(1)

/**
 * The line and the area of a sparkline in a 100 by 40 box. A sample stands at
 * its time in the window, so a short history stays at the right. A null value
 * and a gap break the line into pieces.
 */
export function sparkline(
  samples: ApiMachineSample[],
  pick: (sample: ApiMachineSample) => number | null,
  { endMs, windowMs, zero = false, gapMs = Infinity }: SparkOptions
): { line: string; area: string } {
  const start = endMs - windowMs
  const points = samples.flatMap((sample) => {
    const at = Date.parse(sample.at)
    const value = pick(sample)
    return at >= start && at <= endMs ? [{ at, value }] : []
  })
  const values = points.flatMap((p) => (p.value === null ? [] : [p.value]))
  if (values.length === 0) return { line: "", area: "" }
  const min = zero ? 0 : Math.min(...values)
  const max = Math.max(...values)
  const y = (value: number) =>
    max === min ? 20 : 40 - ((value - min) / (max - min)) * 38
  const x = (at: number) => ((at - start) / windowMs) * 100

  const pieces: { x: number; y: number }[][] = []
  let last: number | null = null
  for (const point of points) {
    if (point.value === null) {
      last = null
      continue
    }
    if (last === null || point.at - last > gapMs) pieces.push([])
    pieces[pieces.length - 1]?.push({ x: x(point.at), y: y(point.value) })
    last = point.at
  }
  const line = pieces
    .map((piece) =>
      piece.map((p, i) => `${i === 0 ? "M" : "L"}${f(p.x)} ${f(p.y)}`).join("")
    )
    .join("")
  const area = pieces
    .map((piece) => {
      const first = piece[0]
      const end = piece[piece.length - 1]
      if (!first || !end) return ""
      return `M${f(first.x)} 40.0${piece.map((p) => `L${f(p.x)} ${f(p.y)}`).join("")}L${f(end.x)} 40.0Z`
    })
    .join("")
  return { line, area }
}
