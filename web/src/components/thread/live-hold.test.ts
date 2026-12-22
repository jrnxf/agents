import { expect, test } from "bun:test"

import { holdLive, type LiveHold, type LiveWant } from "./live-hold"
import { MIN_DISPLAY_MS, REVEAL_MS } from "@/components/chat/live-timing"

// The bug: a fast agent ends a step and then its turn a few ms apart, and
// the live row of the thread shows each label for 3-200ms, too short to
// read, before the end replaces it. This plays such a turn through the hold
// rule and checks what the row shows over time.

const step = (n: number): LiveWant<string> => ({
  key: `step:${n}`,
  value: `step ${n}`,
  final: false,
})
const working: LiveWant<string> = {
  key: "working",
  value: "Working",
  final: false,
}
const end: LiveWant<string> = { key: "end", value: "end", final: true }

/**
 * Plays the wants at their times and wakes at each `wakeAt`, as the hook
 * does. Returns each label with the time it first showed.
 */
function play(events: [number, LiveWant<string>][], until: number) {
  const shown: [number, string][] = []
  let prev: LiveHold<string> | null = null
  let want = events[0]?.[1] ?? working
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
  // A fast turn: Working, a text step of 200ms, a call of 55ms, a text
  // step of 42ms, and the end of the turn 4ms after the last step ends.
  const fast = play(
    [
      [0, working],
      [700, step(1)],
      [900, working],
      [905, step(2)],
      [960, working],
      [968, step(3)],
      [1010, working],
      [1014, end],
    ],
    3000,
  )
  // No step lasted the reveal delay, so no step label drew, and nothing
  // held the end.
  expect(fast).toEqual([
    [0, "Working"],
    [1014, "end"],
  ])

  // Steps that last past the reveal, then the end 40ms after the last one.
  const slow = play(
    [
      [0, working],
      [700, step(1)],
      [1300, step(2)],
      [1800, working],
      [1840, end],
    ],
    4000,
  )
  expect(slow).toEqual([
    [0, "Working"],
    [700 + REVEAL_MS, "step 1"],
    [1000 + MIN_DISPLAY_MS, "step 2"],
    [1600 + MIN_DISPLAY_MS, "end"],
  ])
  for (const [i, [at]] of slow.entries()) {
    const next = slow[i + 1]
    if (next !== undefined) {
      expect(next[0] - at).toBeGreaterThanOrEqual(MIN_DISPLAY_MS)
    }
  }

  // The end draws no label to hold: a turn that goes on after a card (or a
  // new turn, which mounts one frame before it runs) shows its row at once.
  const resumed = play(
    [
      [0, end],
      [10, step(4)],
    ],
    1000,
  )
  expect(resumed).toEqual([
    [0, "end"],
    [10, "step 4"],
  ])
})
