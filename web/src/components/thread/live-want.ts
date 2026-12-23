// What the live row of a thread turn wants to show, from the view model of
// the turn, for the hold rule of `live-hold.ts`. No React, so `bun test`
// covers the model, this step and the hold together.
import {
  thinkingRow,
  type LiveRow,
  type ThreadTurn,
} from "@jrnxf/agents/chat/client"

import type { LiveWant } from "./live-hold"

/**
 * What the live row of the turn wants to show now: the call that runs or
 * "Thinking", no row while a text streams in its place, or the end once the
 * turn ended or a card waits. In the wait after a text, a "Thinking" that
 * shows stays. A call that waits for its input counts its reveal from its
 * open, under "Thinking" or under no row after a text, and those two stand
 * for it.
 */
export function liveWant(turn: ThreadTurn): LiveWant<LiveRow | null> {
  if (!turn.running || turn.waiting) {
    return { key: "end", value: null, kind: "end" }
  }
  const row = turn.liveStep
  const thinking = thinkingRow(turn.workMs)
  const want: LiveWant<LiveRow | null> =
    row === null
      ? {
          key: "blank",
          value: null,
          kind: "blank",
          ...(turn.liveQuiet
            ? { keep: { key: thinking.key, value: thinking } }
            : {}),
        }
      : { key: row.key, value: row, kind: "label" }
  if (turn.liveOpening === null) return want
  return {
    ...want,
    opening: turn.liveOpening,
    ...(row === null || row.key === thinking.key ? { stands: true } : {}),
  }
}

/** Whether two rows say the same words: the clock of the turn aside. */
export function sameWords(a: LiveRow | null, b: LiveRow | null): boolean {
  return a === null || b === null
    ? a === b
    : a.verb === b.verb && a.argument === b.argument
}
