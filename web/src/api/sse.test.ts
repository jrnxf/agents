import { describe, expect, test } from "bun:test"

import { initialLiveRuns, parseLiveFrame, reduceLiveRuns } from "./live-frames"
import { snapshotWatch } from "./sse"

import type { ApiLiveFrame, ApiLiveRun } from "@platform/http/api-types"

describe("parseLiveFrame", () => {
  test("bad JSON gives null", () => {
    expect(parseLiveFrame("run", "{")).toBeNull()
  })
})

const liveRun = (over: Partial<ApiLiveRun> = {}): ApiLiveRun => ({
  id: "r1",
  agentId: "echo",
  number: 1,
  title: "Echo alpha",
  state: "running",
  chain: "r1",
  threadTitle: "Echo alpha",
  threadRuns: 1,
  continues: null,
  step: null,
  startedAt: null,
  createdAt: "2026-11-27T14:00:00.000Z",
  ...over,
})

describe("reduceLiveRuns", () => {
  test("a snapshot replaces the list", () => {
    const first = reduceLiveRuns(initialLiveRuns, {
      type: "snapshot",
      runs: [liveRun()],
    })
    const next = reduceLiveRuns(first, {
      type: "snapshot",
      runs: [liveRun({ id: "r2" })],
    })
    expect(next.map((r) => r.id)).toEqual(["r2"])
  })

  test("a run frame adds a live run and updates a known one", () => {
    const added = reduceLiveRuns([], { type: "run", run: liveRun() })
    expect(added).toHaveLength(1)
    const updated = reduceLiveRuns(added, {
      type: "run",
      run: liveRun({ state: "waiting" }),
    })
    expect(updated).toHaveLength(1)
    expect(updated[0]?.state).toBe("waiting")
  })

  test("a run that ended leaves the list", () => {
    const list = [liveRun(), liveRun({ id: "r2" })]
    const next = reduceLiveRuns(list, {
      type: "run",
      run: liveRun({ state: "succeeded" }),
    })
    expect(next.map((r) => r.id)).toEqual(["r2"])
  })

  test("a step frame sets the step of that run only", () => {
    const list = [liveRun(), liveRun({ id: "r2" })]
    const next = reduceLiveRuns(list, { type: "step", runId: "r2", step: 4 })
    expect(next.map((r) => r.step)).toEqual([null, 4])
    // A step frame for an unknown run changes nothing.
    expect(reduceLiveRuns(list, { type: "step", runId: "zz", step: 1 })).toBe(
      list,
    )
  })
})

describe("snapshotWatch", () => {
  test("is true for each snapshot after the first, and for no other frame", () => {
    const isResync = snapshotWatch()
    const snapshot: ApiLiveFrame = { type: "snapshot", runs: [] }
    expect(isResync(snapshot)).toBe(false)
    expect(isResync({ type: "run", run: liveRun() })).toBe(false)
    expect(isResync(snapshot)).toBe(true)
    expect(isResync({ type: "step", runId: "r1", step: 2 })).toBe(false)
    expect(isResync(snapshot)).toBe(true)
  })
})
