import { afterEach, expect, jest, test } from "bun:test"

import { initialLiveRuns, parseLiveFrame, reduceLiveRuns } from "./live-frames"
import { followLive } from "./live-stream"
import { snapshotWatch } from "./sse"

import type { Connection, Fetch } from "@jrnxf/tiller/chat/client"
import type { ApiLiveRun } from "@platform/http/api-types"

afterEach(() => {
  jest.useRealTimers()
})

async function until(check: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 5000; turn++) {
    if (check()) return
    await Promise.resolve()
  }
  throw new Error(`Never reached: ${what}`)
}

const liveRun = (id: string): ApiLiveRun => ({
  id,
  agentId: "echo",
  number: 1,
  title: `Echo ${id}`,
  state: "running",
  chain: id,
  threadTitle: `Echo ${id}`,
  threadRuns: 1,
  continues: null,
  step: null,
  startedAt: null,
  createdAt: "2026-12-20T09:00:00.000Z",
})

// The bug: after the move off EventSource, the live list stops after one
// dropped connection: a service restart leaves it on the runs of before.
test("the live runs come back after the service restarts, and the lists read again", async () => {
  jest.useFakeTimers()
  const encoder = new TextEncoder()
  const bodies: ReadableStreamDefaultController<Uint8Array>[] = []
  const fetch: Fetch = async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        bodies.push(controller)
      },
    })
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    })
  }
  const snapshot = (id: string) =>
    encoder.encode(
      `event: snapshot\ndata: ${JSON.stringify({ type: "snapshot", runs: [liveRun(id)] })}\n\n`,
    )

  let runs = initialLiveRuns
  let resyncs = 0
  const connections: Connection[] = []
  const isResync = snapshotWatch()
  const stop = followLive({
    fetch,
    url: "/api/events",
    onFrame: (name, event) => {
      const frame = parseLiveFrame(name, event.data)
      if (frame === null) return "continue"
      runs = reduceLiveRuns(runs, frame)
      if (isResync(frame)) resyncs += 1
      return "continue"
    },
    onConnection: (connection) => connections.push(connection),
  })

  await until(() => bodies.length === 1, "the first request")
  bodies[0]?.enqueue(snapshot("r1"))
  await until(() => runs[0]?.id === "r1", "the first snapshot")

  // The service restarts: the body fails, and the next try waits 1s.
  bodies[0]?.error(new TypeError("network error"))
  await until(() => connections.at(-1) === "connecting", "connecting")
  jest.advanceTimersByTime(1000)
  await until(() => bodies.length === 2, "the second request")
  bodies[1]?.enqueue(snapshot("r2"))
  await until(() => runs[0]?.id === "r2", "the second snapshot")

  expect(runs.map((run) => run.id)).toEqual(["r2"])
  expect(resyncs).toBe(1)
  expect(connections).toEqual(["open", "connecting", "open"])
  stop()
})
