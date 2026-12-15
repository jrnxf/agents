// The checks of the live run guards, on the frame log of live-frames.ts.
// The flicker guard (live-states.spec.ts) and the replay loop (replay.ts)
// share them, so a replay of a real run is held to the same rules.
import type { Frame, Shift } from "./live-frames"

// An eye fixation in reading lasts about 200-250ms (spec 2.4). A state that
// shows for less cannot be read.
export const fixationMs = 200

/**
 * The frames from the first live one on, and the frame before it. The frames
 * after the end count too: a live state that the end takes back is a flash.
 */
export function liveWindow(frames: readonly Frame[]): {
  before: Frame | undefined
  frames: Frame[]
} {
  const start = frames.findIndex((frame) => frame.state === "running")
  if (start === -1) return { before: undefined, frames: [] }
  return { before: frames[start - 1], frames: frames.slice(start) }
}

/** A number counts as the same state: a timer that ticks is one state. */
export function shape(text: string): string {
  return text.replaceAll(/\d+(?:\.\d+)?/g, "#")
}

/**
 * Append-only text grows in place: no part of the old text went away, so the
 * old shape is a subsequence of the new one. The text of a call row grows in
 * the middle, as its timer stays at the end.
 */
export function grows(text: string, next: string): boolean {
  const from = shape(text)
  let at = 0
  for (const char of shape(next)) {
    if (at < from.length && char === from[at]) at += 1
  }
  return at === from.length
}

const ms = (value: number) => `${Math.round(value)}ms`

type Shown = { text: string; from: number }
export type Life = {
  key: string
  start: number
  /**
   * The row was in the frame before the live ones, so its start is not
   * known.
   */
  early: boolean
  shown: Shown[]
  end: number | null
}

/**
 * Each visible row from the frame it showed in to the frame it left.
 * `before` is the frame before the live ones.
 */
export function rowLives(
  frames: readonly Frame[],
  before: Frame | undefined,
): Life[] {
  const earlier = new Set(before?.rows.map(([key]) => key) ?? [])
  const lives: Life[] = []
  const open = new Map<string, Life>()
  for (const [index, frame] of frames.entries()) {
    const keys = new Set<string>()
    for (const [key, text] of frame.rows) {
      keys.add(key)
      const life = open.get(key)
      if (life === undefined) {
        const started: Life = {
          key,
          start: frame.at,
          // With no frame before, the page opened on a live run.
          early: index === 0 && (before === undefined || earlier.has(key)),
          shown: [{ text, from: frame.at }],
          end: null,
        }
        open.set(key, started)
        lives.push(started)
        continue
      }
      const current = life.shown.at(-1)
      if (current !== undefined && shape(current.text) !== shape(text)) {
        life.shown.push({ text, from: frame.at })
      }
    }
    for (const [key, life] of open) {
      if (keys.has(key)) continue
      life.end = frame.at
      open.delete(key)
    }
  }
  return lives
}

// The part of two texts that differs, with a few words before it, so a
// finding on a long transcript names the change and not the whole page.
const CONTEXT = 40
const LONGEST = 160
function clip(text: string, max = LONGEST): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}
function change(before: string, after: string): [string, string] {
  let head = 0
  while (
    head < before.length &&
    head < after.length &&
    before[head] === after[head]
  ) {
    head += 1
  }
  let tail = 0
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before.at(-1 - tail) === after.at(-1 - tail)
  ) {
    tail += 1
  }
  const from = Math.max(0, head - CONTEXT)
  const lead = from === 0 ? "" : "…"
  const part = (text: string) =>
    lead + clip(text.slice(from, text.length - tail)) + (tail > 0 ? "…" : "")
  return [part(before), part(after)]
}

/**
 * The states that showed for less than one fixation. Two kinds are allowed
 * (issue 09): text that grows in place, and the last state of a call, which
 * is its final state.
 */
export function shortStates(lives: readonly Life[], zero: number): string[] {
  const found: string[] = []
  for (const life of lives) {
    const { key, shown, end } = life
    if (end !== null && !life.early && end - life.start < fixationMs) {
      const text = clip(shown.at(-1)?.text ?? "")
      found.push(
        `at ${ms(life.start - zero)}, ${key} showed for ${ms(end - life.start)}: "${text}"`,
      )
      continue
    }
    // A state starts where the text last changed other than by growth, so
    // text that grows in place counts as one state. The start of the first
    // state of a row in the first frame is not known.
    let since = life.start
    let known = !life.early
    for (const [index, state] of shown.entries()) {
      const next = shown[index + 1]
      if (next === undefined) {
        // The last state of a part must show long enough before the part
        // goes. For a call it is its final state. The check of the whole row
        // above covers a row with one state.
        if (end === null || !known || since === life.start) continue
        if (end - since < fixationMs) {
          found.push(
            `at ${ms(since - zero)}, ${key} showed "${clip(state.text)}" for ${ms(end - since)}, then went away`,
          )
        }
        continue
      }
      if (grows(state.text, next.text)) continue
      // The text that went away came after the last state that the next
      // text still holds.
      let gone = since
      let goneKnown = known
      for (let held = index - 1; held >= 0; held -= 1) {
        const kept = shown[held]
        const after = shown[held + 1]
        if (kept === undefined || after === undefined) break
        if (after.from <= since) break
        if (grows(kept.text, next.text)) {
          gone = after.from
          goneKnown = true
          break
        }
      }
      if (goneKnown && next.from - gone < fixationMs) {
        const [was, then] = change(state.text, next.text)
        found.push(
          `at ${ms(gone - zero)}, ${key} showed "${was}" for ${ms(next.from - gone)}, then "${then}"`,
        )
      }
      since = next.from
      known = true
    }
  }
  return found
}

function amount(cost: string): number {
  return Number(cost.slice(1))
}

/** The last time in the text of a row, in seconds: "1m 5s", "0.7s". */
function lastTime(text: string): number | null {
  const times = [...text.matchAll(/(?:(\d+)m\s*)?(\d+(?:\.\d+)?)s/g)]
  const time = times.at(-1)
  if (time === undefined) return null
  return Number(time[1] ?? 0) * 60 + Number(time[2])
}

/**
 * The header cost, a call timer or the thinking timer that went down while
 * the run was live.
 */
export function fallingNumbers(
  frames: readonly Frame[],
  lives: Life[],
): string[] {
  const found: string[] = []
  // The run row holds the final cost after the end, so only live frames
  // count.
  const live = frames.filter((frame) => frame.state === "running")
  let cost: string | null = null
  for (const frame of live) {
    if (frame.cost === null) continue
    if (cost !== null && amount(frame.cost) < amount(cost)) {
      found.push(`the cost went from ${cost} to ${frame.cost}`)
    }
    cost = frame.cost
  }
  for (const life of lives) {
    if (!life.key.startsWith("step") && life.key !== "thinking") continue
    let before: { text: string; secs: number } | null = null
    for (const frame of frames) {
      if (frame.at < life.start || (life.end !== null && frame.at >= life.end))
        continue
      const text = frame.rows.find(([key]) => key === life.key)?.[1]
      const secs = text === undefined ? null : lastTime(text)
      if (text === undefined || secs === null) continue
      // One tick of a timer in tenths is 0.1s.
      if (before !== null && secs < before.secs - 0.05) {
        found.push(
          `the timer of ${life.key} went from "${before.text}" to "${text}"`,
        )
      }
      before = { text, secs }
    }
  }
  return found
}

/**
 * The layout shifts of the live window. A shift with no input before it
 * moves what a person reads (end-of-run.spec.ts guards the end alone).
 */
export function liveShifts(
  shifts: readonly Shift[],
  frames: readonly Frame[],
  zero: number,
): string[] {
  const start = frames[0]?.at ?? 0
  return shifts
    .filter((shift) => shift.at >= start && shift.value > 0.001)
    .map(
      (shift) =>
        `at ${ms(shift.at - zero)}, the layout shifted by ${shift.value.toFixed(4)}`,
    )
}
