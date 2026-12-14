// The states of a tool row on the live run page (spec "a live run page that
// does not flicker or jump", 4.3): hidden, visible, lingering, then folded
// or kept. All times are on the service clock, so a reload of a live run
// draws the same states and does not start them again. No React and no DOM,
// so `bun test` covers it.
import { callPhase, type OutlineCall } from "@jrnxf/agents/chat/client"

import { FLIP_BACK_HOLD_MS, MIN_DISPLAY_MS, REVEAL_MS } from "./live-timing"

/**
 * When the row of a call is in sight: from its reveal to the end of its
 * linger. `to` is Infinity while the call runs. A window with `to <= from`
 * never draws: the call ended while its row was hidden.
 */
export type RowWindow = { from: number; to: number }

/**
 * The window of the row of a call. The row shows `REVEAL_MS` after the step
 * opened, and stays until it was in sight for `MIN_DISPLAY_MS` and the call
 * ended. A call with no start time shows at once, and one with no end time
 * folds at once, as before these states.
 */
export function rowWindow(call: OutlineCall): RowWindow {
  const { step } = call
  const opened = step.openedAt ?? step.startedAt
  // A Bash call shows once its command has text (`writesUnseen`): from the
  // first text of the command, or from its whole input. The first is the
  // time a delta came, so a late delta can put it after the input. The
  // input ends that wait in any case.
  const text =
    step.toolName === "Bash"
      ? Math.min(step.commandShownAt ?? Infinity, step.inputAt ?? Infinity)
      : Infinity
  // With neither time, the reveal counts from the open alone.
  const shown = Number.isFinite(text) ? text : -Infinity
  const from = opened === null ? -Infinity : Math.max(opened + REVEAL_MS, shown)
  if (callPhase(step) !== "finished") return { from, to: Infinity }
  const end = step.resultAt
  if (end === null || end < from) return { from, to: from }
  return { from, to: Math.max(end, from + MIN_DISPLAY_MS) }
}

const inSight = (window: RowWindow, now: number): boolean =>
  window.from <= now && now < window.to

/** What the live slot shows: a call by its step, thinking, or nothing. */
export type SlotPick =
  | { kind: "call"; step: number }
  | { kind: "thinking"; since: number | null }
  | null

/**
 * What the live slot shows at `now`, and the next time that can change with
 * no new event.
 *
 * - The newest call whose row is in sight comes first.
 * - Else thinking shows, once the model thought for `FLIP_BACK_HOLD_MS`. A
 *   call that showed stays until then, so a short gap between two model
 *   requests does not flash "Thinking". In a new section, with no call to
 *   keep, thinking shows at once.
 * - Else the slot keeps what it showed while a hidden call runs, or until
 *   `FLIP_BACK_HOLD_MS` after the last start or end of a call. So a fast call
 *   between two thoughts does not empty the slot for a frame.
 *
 * `calls` are the calls of the newest section that the slot can show, in
 * order. `prev` is what the slot showed last.
 */
export function pickSlot(input: {
  calls: readonly OutlineCall[]
  thinking: { since: number | null } | null
  prev: SlotPick
  now: number
}): { pick: SlotPick; wakeAt: number | null } {
  const { calls, thinking, prev, now } = input
  const rows = calls.map((call) => ({ call, window: rowWindow(call) }))
  const edges = rows.flatMap((r) => [r.window.from, r.window.to])
  const seen = rows.filter((r) => inSight(r.window, now)).at(-1)
  // The call that the slot showed, while it is still a call of the section.
  const held =
    prev?.kind === "call"
      ? rows.find((r) => r.call.step.step === prev.step)
      : undefined
  // A call of an older section: the slot moved on, and cannot keep it.
  const gone = prev?.kind === "call" && held === undefined
  const kept = gone ? null : prev
  const wake = (pick: SlotPick) => ({ pick, wakeAt: nextEdge(edges, now) })
  if (seen !== undefined) {
    return wake({ kind: "call", step: seen.call.step.step })
  }
  if (thinking !== null) {
    const ready =
      prev?.kind === "thinking" || thinking.since === null || gone
        ? -Infinity
        : thinking.since + FLIP_BACK_HOLD_MS
    edges.push(ready)
    return wake(
      now < ready ? kept : { kind: "thinking", since: thinking.since },
    )
  }
  const pending = rows.some(
    (r) => r.window.to === Infinity && now < r.window.from,
  )
  const last = Math.max(
    ...rows.flatMap(({ call: { step } }) => [
      step.openedAt ?? -Infinity,
      step.resultAt ?? -Infinity,
    ]),
  )
  const quietAt = last + FLIP_BACK_HOLD_MS
  edges.push(quietAt)
  return wake(pending || now < quietAt ? kept : null)
}

/** The first time after `now` in `edges`, or null for none. */
export function nextEdge(edges: readonly number[], now: number): number | null {
  const ahead = edges.filter((at) => at > now && Number.isFinite(at))
  return ahead.length === 0 ? null : Math.min(...ahead)
}
