import {
  follow,
  initialSessionView,
  reduceSessionView,
  segmentOf,
} from "@jrnxf/agents/chat/client"
import {
  SessionGoneError,
  type SessionFrame,
} from "@jrnxf/agents/chat/protocol"
import { afterEach, describe, expect, test } from "bun:test"

import {
  chainFrames,
  chainSource,
  type ChainRuns,
  type EarlierOptions,
} from "./session-source"

// The stored events of each run, by seq. A run with `ended` sends its end
// frame after the replay.
type FakeRun = { seqs: number[]; ended: boolean }

// Short times, so a cut read does not hold a test.
const fast: EarlierOptions = {
  connectMs: 20,
  idleMs: 20,
  refillMs: 0,
  atOnce: 3,
}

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
  test("an earlier run that fails or hangs does not hold the newest run", async () => {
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
      {
        ...fast,
        refillMs: 60_000,
      },
    )) {
      seen.push(frame)
      if (frame.type === "live") break
    }
    controller.abort()

    expect(
      seen.flatMap((frame) => (frame.type === "event" ? [frame.segment] : [])),
    ).toEqual(["newest"])
    expect(seen.at(-1)).toEqual({ type: "live", segment: "newest" })
  })

  // Bug: an earlier run that answers 503 for a moment (a restart of the
  // service) is missing from the chat until the page loads again.
  test("an earlier run that fails for a moment shows once it loads, after the newest run", async () => {
    const chain = fixedChain(["earlier", "newest"])
    let earlierTries = 0
    async function* frames(
      url: string,
      options: { from: string | null; signal: AbortSignal },
    ): AsyncGenerator<SessionFrame> {
      const id = url.split("/").at(-2) ?? ""
      if (id === "earlier") {
        earlierTries += 1
        if (earlierTries === 1) throw new Error("The stream answered 503.")
        yield { type: "event", cursor: "1", event: { type: "x" } }
        yield { type: "end", state: "succeeded" }
        return
      }
      if (options.from === null) {
        yield { type: "event", cursor: "1", event: { type: "x" } }
      }
      yield { type: "live" }
      // The newest run is live, and its stream stays open until the chat
      // cuts it.
      await new Promise((resolve) =>
        options.signal.addEventListener("abort", resolve),
      )
      throw new DOMException("The read was cut.", "AbortError")
    }

    const controller = new AbortController()
    let view = initialSessionView()
    await follow(
      {
        subscribe: (from, signal) =>
          chainFrames(chain, from, signal, frames, fast),
      },
      controller.signal,
      {
        frame: (frame) => {
          view = reduceSessionView(view, { type: "frame", frame })
          if (segmentOf(view, "earlier")?.view.ended === true) {
            controller.abort()
          }
        },
        connection: () => undefined,
      },
    )

    // The newest run showed first, and the earlier run came after.
    expect(view.segments.map((segment) => segment.id)).toEqual([
      "newest",
      "earlier",
    ])
    expect(segmentOf(view, "earlier")?.items).toHaveLength(1)
    // The second subscription goes on after the event of the newest run.
    expect(segmentOf(view, "newest")?.items).toHaveLength(1)
  })
})

describe("chainSource send", () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  // Bug: a Send now that the service refuses after the steer went in sends
  // the message a second time, as a follow-up.
  test("a refused Send now does not send the message again as a follow-up", async () => {
    const posts: string[] = []
    globalThis.fetch = (async (input: string) => {
      const path = String(input)
      posts.push(path.split("/").slice(4).join("/"))
      const answer = (status: number, body: unknown) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        })
      if (path.endsWith("/follow-up")) {
        return answer(409, {
          error: { code: "not_ended", message: "The run is running." },
        })
      }
      if (path.endsWith("/now")) {
        return answer(409, {
          error: { code: "read", message: "The model read the steer." },
        })
      }
      return answer(200, { id: "s1", kind: "steer" })
    }) as unknown as typeof fetch

    const source = chainSource(fixedChain(["r1"]))
    const sent = source.send?.({ id: "d1", text: "Stop." }, "interrupt")
    await expect(sent).rejects.toThrow("The model read the steer.")
    expect(posts).toEqual(["follow-up", "steer", "steer/s1/now"])
  })
})
