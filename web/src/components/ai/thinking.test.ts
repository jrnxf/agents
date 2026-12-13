import { describe, expect, test } from "bun:test"

import { idleSince } from "./thinking"

const step = (
  kind: "tool" | "text" | "thinking",
  at: { startedAt: number; resultAt?: number },
) => ({
  kind,
  startedAt: at.startedAt,
  resultAt: at.resultAt ?? null,
  usageAt: null,
  durationMs: null,
})

describe("idleSince", () => {
  // The count of the thinking row is the time since this value. A later value
  // takes the count away for a frame (when the thought closes) or starts it
  // again (when the wait turns into a thinking step).
  test("the thinking count goes away one frame before its row", () => {
    const tool = step("tool", { startedAt: 1000, resultAt: 2000 })
    const waiting = { startedAt: 0, steps: [tool], waits: [] }
    const thinking = {
      ...waiting,
      steps: [tool, step("thinking", { startedAt: 2400 })],
    }
    const closed = {
      ...waiting,
      steps: [tool, step("thinking", { startedAt: 2400, resultAt: 9000 })],
    }
    expect(idleSince(waiting)).toBe(2000)
    expect(idleSince(thinking)).toBe(2000)
    expect(idleSince(closed)).toBe(2000)
  })

  test("a step that is not a thought starts the next thought", () => {
    const view = {
      startedAt: 0,
      steps: [
        step("thinking", { startedAt: 100, resultAt: 900 }),
        step("tool", { startedAt: 1000, resultAt: 2000 }),
      ],
      waits: [{ to: 2500 }],
    }
    expect(idleSince(view)).toBe(2500)
  })

  test("a run with no step thinks from its start", () => {
    expect(idleSince({ startedAt: 700, steps: [], waits: [] })).toBe(700)
    expect(idleSince({ startedAt: null, steps: [], waits: [] })).toBeNull()
  })
})
