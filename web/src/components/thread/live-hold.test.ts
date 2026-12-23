import { expect, test } from "bun:test"

import {
  GIVE_WAY_MS,
  holdLive,
  type LiveHold,
  type LiveWant,
} from "./live-hold"
import { MIN_DISPLAY_MS, REVEAL_MS } from "@/components/chat/live-timing"

// The bug: a fast agent ends a step and then its turn a few ms apart, and
// the live row of the thread showed each label for 3-200ms, too short to
// read, before the end replaces it. This plays such a turn through the hold
// rule and checks what the row shows over time.

const call = (n: number): LiveWant<string> => ({
  key: `call:${n}`,
  value: `call ${n}`,
  kind: "label",
})
const thinking: LiveWant<string> = {
  key: "thinking",
  value: "Thinking",
  kind: "label",
}
// A text streams in the place of the row.
const blank: LiveWant<string> = { key: "blank", value: "blank", kind: "blank" }
const end: LiveWant<string> = { key: "end", value: "end", kind: "end" }

/**
 * Plays the wants at their times and wakes at each `wakeAt`, as the hook
 * does. Returns each label with the time it first showed.
 */
function play(events: [number, LiveWant<string>][], until: number) {
  const shown: [number, string][] = []
  let prev: LiveHold<string> | null = null
  let want = events[0]?.[1] ?? thinking
  let wake: number | null = null
  const times = new Set(events.map(([at]) => at))
  for (let now = 0; now <= until; now++) {
    const event = events.find(([at]) => at === now)
    if (event !== undefined) want = event[1]
    if (!times.has(now) && wake !== now) continue
    const result: { state: LiveHold<string>; wakeAt: number | null } = holdLive(
      prev,
      want,
      now,
    )
    if (shown.at(-1)?.[1] !== result.state.shown.value) {
      shown.push([now, result.state.shown.value])
    }
    prev = result.state
    wake = result.wakeAt
  }
  return shown
}

// Value: a unit test of the pure rule, the lowest level that proves it. The
// row redraws on each event of the stream, so a change to the thread view
// model can bring the flicker back with no other test failing.
test("the live row shows no label for less than the minimum display, and ends within it", () => {
  // A fast turn: Thinking, a text of 200ms, a call of 55ms, a text of
  // 42ms, and the end of the turn 4ms after the last text ends.
  const fast = play(
    [
      [0, thinking],
      [700, blank],
      [905, call(1)],
      [960, thinking],
      [968, blank],
      [1014, end],
    ],
    3000,
  )
  // The call did not last the reveal delay, so it never drew, and nothing
  // held the end.
  expect(fast).toEqual([
    [0, "Thinking"],
    [700, "blank"],
    [1014, "end"],
  ])

  // Calls that last past the reveal, then the end 40ms after the last one.
  const slow = play(
    [
      [0, thinking],
      [700, call(1)],
      [1300, call(2)],
      [1800, thinking],
      [1840, end],
    ],
    4000,
  )
  expect(slow).toEqual([
    [0, "Thinking"],
    [700 + REVEAL_MS, "call 1"],
    [1000 + MIN_DISPLAY_MS, "call 2"],
    [1600 + MIN_DISPLAY_MS, "end"],
  ])
  for (const [i, [at]] of slow.entries()) {
    const next = slow[i + 1]
    if (next !== undefined) {
      expect(next[0] - at).toBeGreaterThanOrEqual(MIN_DISPLAY_MS)
    }
  }

  // A call of 1.4s, then a burst of twelve calls of 180ms, with a gap of
  // "Thinking" after each. No call of the burst lasts the reveal, but the
  // row must not keep the first call, which ended: the newest call shows
  // once the row wanted to leave it for the reveal delay. Here the row
  // shows calls only, so each "Thinking" gap is a new state too. A row that
  // shows "Thinking" when a burst starts keeps it, as each gap wants the
  // shown state again.
  const burst = play(
    [
      [0, call(1)],
      ...Array.from({ length: 12 }, (_, i): [number, LiveWant<string>][] => [
        [1400 + i * 185, call(i + 2)],
        [1580 + i * 185, thinking],
      ]).flat(),
      [3620, end],
    ],
    6000,
  )
  expect(burst).toEqual([
    [0, "call 1"],
    [1400 + REVEAL_MS, "call 3"],
    [1700 + MIN_DISPLAY_MS, "call 6"],
    [2300 + MIN_DISPLAY_MS, "call 10"],
    [2900 + MIN_DISPLAY_MS, "call 13"],
    [3500 + MIN_DISPLAY_MS, "end"],
  ])

  // A state whose words change keeps its key: the new words show at once,
  // and the hold keeps them to the end.
  const bare: LiveWant<string> = {
    key: "call:5",
    value: "Run ls",
    kind: "label",
  }
  const full: LiveWant<string> = { ...bare, value: "Run ls -la" }
  const late = play(
    [
      [0, blank],
      [100, bare],
      [500, full],
      [700, end],
    ],
    2000,
  )
  expect(late).toEqual([
    [0, "blank"],
    [100 + REVEAL_MS, "Run ls"],
    [500, "Run ls -la"],
    [400 + MIN_DISPLAY_MS, "end"],
  ])

  // A call opens under "Thinking" and its input comes 400ms later: a Write
  // with a slow input that ends 50ms after it. The reveal counts from the
  // open, so the call shows with its input. From its input it would never
  // last the reveal, and the row said "Thinking" through the whole call.
  const opens: LiveWant<string> = { ...thinking, opening: "call:7" }
  const fastCall = play(
    [
      [0, thinking],
      [1000, opens],
      [1400, call(7)],
      [1450, thinking],
      [3000, end],
    ],
    4000,
  )
  expect(fastCall).toEqual([
    [0, "Thinking"],
    [1400, "call 7"],
    [1400 + MIN_DISPLAY_MS, "Thinking"],
    [3000, "end"],
  ])

  // Right after a text, the call opens under no row. The reveal still
  // counts from the open, so the call shows with its input. If the blank
  // lost its `opening`, the call would wait 300ms from its input and never
  // show.
  const waits: LiveWant<string> = {
    ...blank,
    opening: "call:7",
    stands: true,
  }
  const afterText = play(
    [
      [0, thinking],
      [500, blank],
      [1000, waits],
      [1400, call(7)],
      [1450, thinking],
      [3000, end],
    ],
    4000,
  )
  expect(afterText).toEqual([
    [0, "Thinking"],
    [MIN_DISPLAY_MS, "blank"],
    [1400, "call 7"],
    [1400 + MIN_DISPLAY_MS, "Thinking"],
    [3000, "end"],
  ])

  // "Thinking" that stands for the call gives way to it after 200ms, not
  // 600ms. The call came and ended in those 200ms, but it lasted its reveal
  // from its open, so it still shows when they are over.
  const stands: LiveWant<string> = { ...thinking, opening: "call:7" }
  const givesWay = play(
    [
      [0, waits],
      [1300, { ...stands, stands: true }],
      [1650, call(7)],
      [1700, thinking],
      [4000, end],
    ],
    5000,
  )
  expect(givesWay).toEqual([
    [0, "blank"],
    [1300 + REVEAL_MS, "Thinking"],
    [1600 + GIVE_WAY_MS, "call 7"],
    [1800 + MIN_DISPLAY_MS, "Thinking"],
    [4000, "end"],
  ])

  // A text that streams before that time takes the place of the call, as
  // the end does. Else the call first drew under the text, and the row
  // stayed under it for up to 787ms.
  const textFirst = play(
    [
      [0, waits],
      [1300, { ...stands, stands: true }],
      [1650, call(7)],
      [1700, thinking],
      [1750, blank],
      [4000, end],
    ],
    5000,
  )
  expect(textFirst).toEqual([
    [0, "blank"],
    [1300 + REVEAL_MS, "Thinking"],
    [1600 + MIN_DISPLAY_MS, "blank"],
    [4000, "end"],
  ])

  // The end draws no row to hold: a turn that goes on after a card (or a
  // new turn, which mounts one frame before it runs) shows its row at once.
  const resumed = play(
    [
      [0, end],
      [10, call(4)],
    ],
    1000,
  )
  expect(resumed).toEqual([
    [0, "end"],
    [10, "call 4"],
  ])
})
