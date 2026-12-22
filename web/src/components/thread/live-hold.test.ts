import { expect, test } from "bun:test"

import { holdLive, type LiveHold, type LiveWant } from "./live-hold"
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

  // A call opens before its input, and its verb and argument come from the
  // input. The row showed a bare "Run" for about 100ms, then "Delete rm -rf
  // build". The call waits for its input: it shows the moment the input
  // comes if the reveal passed, else when the reveal ends, and its hold
  // counts from then.
  const bare: LiveWant<string> = {
    key: "call:5",
    value: "Run",
    kind: "label",
    ready: false,
  }
  const full: LiveWant<string> = { ...bare, value: "Delete build", ready: true }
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
    [500, "Delete build"],
    [500 + MIN_DISPLAY_MS, "end"],
  ])
  const soon = play(
    [
      [0, blank],
      [100, bare],
      [200, full],
    ],
    2000,
  )
  expect(soon).toEqual([
    [0, "blank"],
    [100 + REVEAL_MS, "Delete build"],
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
