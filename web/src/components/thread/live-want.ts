// What the live row of a thread turn wants to show, from the view model of
// the turn, for the hold rule of `live-hold.ts`. No React, so `bun test`
// covers the model, this step and the hold together.
import type { LiveRow, ThreadTurn } from "@jrnxf/agents/chat/client"

import type { LiveWant } from "./live-hold"

/**
 * What the live row of the turn wants to show now: the call that runs or
 * "Thinking" while a thought streams, no row while a text streams in its
 * place, a quiet gap while no step streams, or the end once the turn ended
 * or a card waits. A call that waits for its input counts its reveal from
 * its open, and the quiet gap stands for it.
 */
export function liveWant(turn: ThreadTurn): LiveWant<LiveRow | null> {
  if (!turn.running || turn.waiting) {
    return { key: "end", value: null, kind: "end" }
  }
  const row = turn.liveStep
  const want: LiveWant<LiveRow | null> =
    row !== null
      ? { key: row.key, value: row, kind: "label" }
      : turn.liveText
        ? { key: "text", value: null, kind: "text" }
        : { key: "quiet", value: null, kind: "quiet" }
  if (turn.liveOpening === null) return want
  return {
    ...want,
    opening: turn.liveOpening,
    ...(want.kind === "quiet" ? { stands: true } : {}),
  }
}

/** Whether two rows say the same words: the clock of the turn aside. */
export function sameWords(a: LiveRow | null, b: LiveRow | null): boolean {
  return a === null || b === null
    ? a === b
    : a.verb === b.verb && a.argument === b.argument
}
