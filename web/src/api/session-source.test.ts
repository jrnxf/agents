import {
  SessionGoneError,
  type SessionFrame,
} from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"

import { chainFrames, type ChainRuns } from "./session-source"

// The stored events of each run, by seq. A run with `ended` sends its end
// frame after the replay.
type FakeRun = { seqs: number[]; ended: boolean }

function fixedChain(ids: string[]): ChainRuns {
  return {
    runs: () => ids,
    changed: (signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve())
      }),
  }
}

describe("chainFrames", () => {
  // Bug: a reload of a chat with a follow-up shows an event two times, or
  // loses the events of the follow-up.
  test("a resume in an earlier run goes on into the next run with no event twice and none lost", async () => {
    const runs: Record<string, FakeRun> = {
      a: { seqs: [1, 2, 3], ended: true },
      b: { seqs: [1, 2], ended: false },
    }
    // The page loads the chat after the follow-up started.
    const chain = fixedChain(["a", "b"])
    const requests: [string, string | null][] = []
    async function* frames(
      url: string,
      options: { from: string | null },
    ): AsyncGenerator<SessionFrame> {
      const id = url.split("/").at(-2) ?? ""
      requests.push([id, options.from])
      const run = runs[id]
      if (run === undefined) return
      const after = Number(options.from ?? 0)
      for (const seq of run.seqs.filter((seq) => seq > after)) {
        yield { type: "event", cursor: String(seq), event: { type: "x" } }
      }
      yield { type: "live" }
      if (run.ended) yield { type: "end", state: "succeeded" }
    }

    const controller = new AbortController()
    const seen: SessionFrame[] = []
    for await (const frame of chainFrames(
      chain,
      "a:2",
      controller.signal,
      frames,
    )) {
      seen.push(frame)
      if (frame.type === "live" && frame.segment === "b") break
    }
    controller.abort()

    expect(requests).toEqual([
      ["a", "2"],
      ["b", null],
    ])
    expect(
      seen.flatMap((frame) => (frame.type === "event" ? [frame.cursor] : [])),
    ).toEqual(["a:3", "b:1", "b:2"])
    // Only the newest run marks the end of the replay.
    expect(
      seen.filter((frame) => frame.type === "live").map((f) => f.segment),
    ).toEqual(["b"])
  })

  // Bug: a chat whose earlier run is gone (404), keeps failing (5xx) or
  // hangs shows "This run was not found", or the skeleton for ever, on the
  // page of its newest run.
  test("an earlier run that fails or hangs is left out, and the newest run still shows", async () => {
    const chain = fixedChain(["gone", "failing", "hung", "newest"])
    async function* frames(
      url: string,
      options: { signal: AbortSignal },
    ): AsyncGenerator<SessionFrame> {
      const id = url.split("/").at(-2) ?? ""
      if (id === "gone") throw new SessionGoneError()
      if (id === "failing") throw new Error("The stream answered 503.")
      if (id === "hung") {
        // A request that never answers, until the chat cuts it.
        await new Promise((resolve) =>
          options.signal.addEventListener("abort", resolve),
        )
        throw new DOMException("The read was cut.", "AbortError")
      }
      yield { type: "event", cursor: "1", event: { type: "x" } }
      yield { type: "live" }
    }

    const controller = new AbortController()
    const seen: SessionFrame[] = []
    for await (const frame of chainFrames(
      chain,
      null,
      controller.signal,
      frames,
      { idleMs: 20, tries: 2, retryMs: 0, atOnce: 3 },
    )) {
      seen.push(frame)
      if (frame.type === "live") break
    }
    controller.abort()

    expect(
      seen.flatMap((frame) => (frame.type === "event" ? [frame.cursor] : [])),
    ).toEqual(["newest:1"])
    expect(seen.at(-1)).toEqual({ type: "live", segment: "newest" })
  })
})
