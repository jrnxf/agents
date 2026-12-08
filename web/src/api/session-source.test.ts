import { describe, expect, test } from "bun:test"

import { chainFrames, type ChainRuns } from "./session-source"

import type { SessionFrame } from "@jrnxf/agents/chat/protocol"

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
})
