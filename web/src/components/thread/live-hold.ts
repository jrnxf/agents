// The hold rule of the live step row of a thread turn: the timing of the run
// page (spec "a live run page that does not flicker or jump", 4.1 and 4.3),
// for the one row that says what the agent does now. A fast agent ends a
// step and then its turn a few ms apart, and the row showed each label for
// 3-200ms. No React and no DOM, so `bun test` covers it.
import { MIN_DISPLAY_MS, REVEAL_MS } from "@/components/chat/live-timing"

/**
 * What the row wants to show. `key` names the state: a step by its number,
 * "Working" between two steps, or the end of the live row. `final` is the
 * end of the live row (the turn ended, or a card waits): it skips the
 * reveal delay, and only waits for the minimum display of the shown label.
 */
export type LiveWant<T> = { key: string; value: T; final: boolean }

/** What the row shows, and what waits to replace it. */
export type LiveHold<T> = {
  /** `since` is when the label first drew. */
  shown: { key: string; value: T; since: number; final: boolean }
  /** The label that waits, and since when the row wants it. */
  next: { key: string; since: number } | null
}

/**
 * The label of the row at `now`, and the next time it can change with no
 * new data:
 *
 * - The first label shows at once, and so does a label after the end: the
 *   end draws no label to hold, so a turn that starts or goes on after a
 *   card shows its row in the first frame.
 * - A new label shows once the row wanted it for `REVEAL_MS`, so a step
 *   that ends sooner never draws. A label that the row stops wanting in
 *   that time never draws either: the newest one starts its own wait.
 * - A label that showed stays for `MIN_DISPLAY_MS`, then the newest label
 *   that is ready takes its place. Until then it keeps the last value it
 *   had, so a step that ended keeps its final time.
 * - The end skips the reveal delay, so it comes at most `MIN_DISPLAY_MS`
 *   after the last label first drew, and never later.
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
          final: want.final,
        },
        next: null,
      },
      wakeAt: null,
    }
  }
  const next =
    prev.next?.key === want.key ? prev.next : { key: want.key, since: now }
  const readyAt = prev.shown.final
    ? -Infinity
    : Math.max(
        want.final ? -Infinity : next.since + REVEAL_MS,
        prev.shown.since + MIN_DISPLAY_MS,
      )
  if (now >= readyAt) {
    return {
      state: {
        shown: {
          key: want.key,
          value: want.value,
          since: now,
          final: want.final,
        },
        next: null,
      },
      wakeAt: null,
    }
  }
  return { state: { shown: prev.shown, next }, wakeAt: readyAt }
}
