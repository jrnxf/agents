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
}

/** What the row shows, and what waits to replace it. */
export type LiveHold<T> = {
  /** `since` is when the state first drew. */
  shown: { key: string; value: T; since: number; kind: LiveWant<T>["kind"] }
  /** The state that waits, and since when the row wants it. */
  next: { key: string; since: number } | null
}

/**
 * The state of the row at `now`, and the next time it can change with no
 * new data:
 *
 * - The first state shows at once, and so does a state after the end: a
 *   turn that starts, or goes on after a card, shows its row in the first
 *   frame.
 * - A label shows once the row wanted it for `REVEAL_MS`, so a call that
 *   ends sooner never draws. A label that the row stops wanting in that
 *   time never draws either: the newest one starts its own wait.
 * - A label that showed stays for `MIN_DISPLAY_MS`, then the newest state
 *   that is ready takes its place. Until then it keeps the last value it
 *   had.
 * - No row (a blank or the end) needs no reveal and no minimum of its own,
 *   so the end comes at most `MIN_DISPLAY_MS` after the last label first
 *   drew, and never later.
 */
export function holdLive<T>(
  prev: LiveHold<T> | null,
  want: LiveWant<T>,
  now: number,
): { state: LiveHold<T>; wakeAt: number | null } {
  if (prev === null || prev.shown.key === want.key) {
    return {
      state: {
        shown: {
          key: want.key,
          value: want.value,
          since: prev?.shown.since ?? now,
          kind: want.kind,
        },
        next: null,
      },
      wakeAt: null,
    }
  }
  const next =
    prev.next?.key === want.key ? prev.next : { key: want.key, since: now }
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
      },
      wakeAt: null,
    }
  }
  return { state: { shown: prev.shown, next }, wakeAt: readyAt }
}
