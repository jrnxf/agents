// The hold rule of the live row of a thread turn: the timing of the run page
// (spec "a live run page that does not flicker or jump", 4.1 and 4.3), for
// the one row that says what the agent does now. A fast agent ends a step
// and then its turn a few ms apart, and the row showed each label for
// 3-200ms. No React and no DOM, so `bun test` covers it.
import { MIN_DISPLAY_MS, REVEAL_MS } from "@/components/chat/live-timing"

/**
 * What the row wants to show. `key` names the state. `kind` is:
 *
 * - `label`: a word in the row, "Thinking" or a call.
 * - `blank`: no row while the turn runs, as a text streams in its place.
 * - `end`: no row, as the turn ended or a card waits.
 */
export type LiveWant<T> = {
  key: string
  value: T
  kind: "label" | "blank" | "end"
  /**
   * False for a label whose words may still change, as a call with no input
   * yet. It never draws as a new state: it waits for its words, and its
   * reveal counts from the first want, so it shows the moment they come if
   * `REVEAL_MS` passed.
   */
  ready?: boolean
}

/** What the row shows, and what waits to replace it. */
export type LiveHold<T> = {
  /** `since` is when the state first drew. `value` is its newest value. */
  shown: { key: string; value: T; since: number; kind: LiveWant<T>["kind"] }
  /**
   * The newest state that waits, and since when the row wants to leave the
   * shown state.
   */
  next: { key: string; since: number } | null
}

/**
 * The state of the row at `now`, and the next time it can change with no
 * new data:
 *
 * - The first state shows at once, and so does a state after the end: a
 *   turn that starts, or goes on after a card, shows its row in the first
 *   frame. A label that is not `ready` waits all the same.
 * - A label shows once the row wanted to leave the shown state for
 *   `REVEAL_MS`, so a call that ends sooner, with the row back on the shown
 *   state, never draws. The wait counts from the first want, not from the
 *   newest: in a burst of calls that each end sooner, the newest call shows
 *   once the wait is over. Else the row kept a call that ended, with a
 *   stopped clock, for as long as the burst ran. A row that shows
 *   "Thinking" keeps it through a burst with a "Thinking" gap after each
 *   call, as each gap wants the shown state again.
 * - A label that showed stays for `MIN_DISPLAY_MS`, then the newest state
 *   that is ready takes its place.
 * - No row (a blank or the end) needs no reveal and no minimum of its own,
 *   so the end comes at most `MIN_DISPLAY_MS` after the last label first
 *   drew, and never later.
 *
 * A state keeps its key while its value changes, as a call whose input
 * comes after it opens: the new value shows at once, with no wait, and a
 * hold keeps it. `same` tells which values differ, so a value that changes
 * in no way the row draws (a clock) leaves the state as it was.
 */
export function holdLive<T>(
  prev: LiveHold<T> | null,
  want: LiveWant<T>,
  now: number,
  same: (a: T, b: T) => boolean = Object.is,
): { state: LiveHold<T>; wakeAt: number | null } {
  if (prev === null) {
    return {
      state: {
        shown: {
          key: want.key,
          value: want.value,
          since: now,
          kind: want.kind,
        },
        next: null,
      },
      wakeAt: null,
    }
  }
  if (prev.shown.key === want.key) {
    const kept = same(prev.shown.value, want.value)
    return {
      state:
        kept && prev.next === null
          ? prev
          : {
              shown: kept ? prev.shown : { ...prev.shown, value: want.value },
              next: null,
            },
      wakeAt: null,
    }
  }
  const next =
    prev.next?.key === want.key
      ? prev.next
      : { key: want.key, since: prev.next?.since ?? now }
  const readyAt =
    want.ready === false
      ? Infinity
      : prev.shown.kind === "end"
        ? -Infinity
        : Math.max(
            want.kind === "label" ? next.since + REVEAL_MS : -Infinity,
            prev.shown.kind === "label"
              ? prev.shown.since + MIN_DISPLAY_MS
              : -Infinity,
          )
  if (now >= readyAt) {
    return {
      state: {
        shown: {
          key: want.key,
          value: want.value,
          since: now,
          kind: want.kind,
        },
        next: null,
      },
      wakeAt: null,
    }
  }
  return {
    state: next === prev.next ? prev : { shown: prev.shown, next },
    wakeAt: readyAt === Infinity ? null : readyAt,
  }
}
