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
   * The key of a call that opened and waits for the words it shows, as a
   * call waits for its input. Any kind can carry it: "Thinking", or no row
   * right after a text. Its reveal counts from when the row first saw it
   * here, not from when it becomes the state the row wants.
   */
  opening?: string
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
  /** The call of `LiveWant.opening`, and since when the row saw it. */
  opened: { key: string; since: number } | null
}

/**
 * The state of the row at `now`, and the next time it can change with no
 * new data:
 *
 * - The first state shows at once, and so does a state after the end: a
 *   turn that starts, or goes on after a card, shows its row in the first
 *   frame.
 * - A label shows once the row wanted to leave the shown state for
 *   `REVEAL_MS`, so a call that ends sooner, with the row back on the shown
 *   state, never draws. The wait counts from the first want, not from the
 *   newest: in a burst of calls that each end sooner, the newest call shows
 *   once the wait is over. Else the row kept a call that ended, with a
 *   stopped clock, for as long as the burst ran. A row that shows
 *   "Thinking" keeps it through a burst with a "Thinking" gap after each
 *   call, as each gap wants the shown state again.
 * - A call that opened before it could show (`LiveWant.opening`) counts
 *   its reveal from when the row first saw it open. A call that lasts the
 *   reveal from its open shows as its words come, and a fast call after a
 *   slow input still shows. This counts under no row too, so a call right
 *   after a text shows as its input comes.
 * - A label that showed stays for `MIN_DISPLAY_MS`, then the newest state
 *   that is ready takes its place.
 * - No row (a blank or the end) needs no reveal and no minimum of its own,
 *   so the end comes at most `MIN_DISPLAY_MS` after the last label first
 *   drew, and never later.
 *
 * A state keeps its key while its value changes: the new value shows at
 * once, with no wait, and a hold keeps it. `same` tells which values
 * differ, so a value that changes in no way the row draws (a clock) leaves
 * the state as it was.
 */
export function holdLive<T>(
  prev: LiveHold<T> | null,
  want: LiveWant<T>,
  now: number,
  same: (a: T, b: T) => boolean = Object.is,
): { state: LiveHold<T>; wakeAt: number | null } {
  const opened =
    want.opening === undefined
      ? null
      : prev?.opened?.key === want.opening
        ? prev.opened
        : { key: want.opening, since: now }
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
        opened,
      },
      wakeAt: null,
    }
  }
  if (prev.shown.key === want.key) {
    const kept = same(prev.shown.value, want.value)
    return {
      state:
        kept && prev.next === null && prev.opened === opened
          ? prev
          : {
              shown: kept ? prev.shown : { ...prev.shown, value: want.value },
              next: null,
              opened,
            },
      wakeAt: null,
    }
  }
  const from = prev.opened?.key === want.key ? prev.opened.since : now
  const next =
    prev.next?.key === want.key
      ? prev.next
      : { key: want.key, since: Math.min(prev.next?.since ?? now, from) }
  const readyAt =
    prev.shown.kind === "end"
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
        opened,
      },
      wakeAt: null,
    }
  }
  return {
    state:
      next === prev.next && opened === prev.opened
        ? prev
        : { shown: prev.shown, next, opened },
    wakeAt: readyAt,
  }
}
