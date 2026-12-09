import { follow } from "@jrnxf/agents/chat/client"
import {
  SessionGoneError,
  type SessionFrame,
  type SessionInfo,
} from "@jrnxf/agents/chat/protocol"
import { QueryClient } from "@tanstack/react-query"
import { afterEach, describe, expect, test } from "bun:test"

import { endedRunQuery, endedRunTries } from "./queries"
import { chainFrames, chainSource, type ChainRuns } from "./session-source"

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

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

/** One SSE message of the run stream. */
function sse(data: { type: string }, id?: number): string {
  return `event: ${data.type}\n${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`
}

function streamOf(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  })
}

const runStart = {
  seq: 1,
  type: "run.start",
  model: "claude-haiku-5-5",
  tools: [],
  sessionId: "session-1",
  resumed: false,
}
const message = { seq: 2, type: "user.message", text: "Also fix the tests." }
const textStart = { seq: 3, type: "step.start", step: 1, kind: "text" }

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

  // Bug: a chat whose earlier run keeps failing never reaches "closed" after
  // its session ended, and reads that run again every few seconds while the
  // tab stays open.
  test("an ended chat closes, and its stream never reads an earlier run", async () => {
    const ended: SessionInfo = {
      state: "ended",
      can: { send: false, cancel: false, approvals: false, attachments: false },
      options: [],
      queued: [],
    }
    const requests: string[] = []
    async function* frames(url: string): AsyncGenerator<SessionFrame> {
      const id = url.split("/").at(-2) ?? ""
      requests.push(id)
      if (id === "failing") throw new Error("The stream answered 503.")
      yield { type: "session", ...ended }
      yield { type: "event", cursor: "1", event: { type: "x" } }
      yield { type: "live" }
      yield { type: "end", state: "succeeded" }
    }

    const connections: string[] = []
    await follow(
      {
        subscribe: (from, signal) =>
          chainFrames(fixedChain(["failing", "newest"]), from, signal, frames),
      },
      new AbortController().signal,
      { frame: () => undefined, connection: (c) => connections.push(c) },
    )

    expect(connections.at(-1)).toBe("closed")
    expect(requests).toEqual(["newest"])
  })
})

describe("endedRunQuery", () => {
  // The read waits no time between its tries, so the test does not wait.
  const query = (runId: string) => ({ ...endedRunQuery(runId), retryDelay: 0 })

  // Bug: an earlier run whose read fails in the middle and then answers 503
  // shows its user messages and host events two times once it loads.
  test("a read that fails after part of the replay shows each item once when a later try loads it", async () => {
    const answers = [
      // The connection drops after two events.
      () => streamOf(sse(runStart, 1) + sse(message, 2)),
      () => streamOf("", 503),
      () =>
        streamOf(
          sse(runStart, 1) +
            sse(message, 2) +
            sse(textStart, 3) +
            sse({ type: "end", state: "succeeded" } as { type: string }),
        ),
    ]
    let tries = 0
    globalThis.fetch = (async () =>
      answers[tries++]?.() ?? streamOf("", 503)) as unknown as typeof fetch

    const segment = await new QueryClient().fetchQuery(query("r1"))

    expect(tries).toBe(3)
    expect(segment.items.map((item) => item.event.type)).toEqual([
      "user.message",
    ])
    expect(segment.view.steps.map((step) => step.step)).toEqual([1])
    expect(segment.view.ended).toBe(true)
  })

  // Bug: an earlier run that keeps failing is read again for ever, about
  // every 6 s, while the tab stays open.
  test("a read that keeps failing stops after its tries, and a removed run is read once", async () => {
    let tries = 0
    globalThis.fetch = (async () => {
      tries += 1
      return streamOf("", 503)
    }) as unknown as typeof fetch
    const client = new QueryClient()
    await expect(client.fetchQuery(query("failing"))).rejects.toThrow("503")
    expect(tries).toBe(endedRunTries)

    tries = 0
    globalThis.fetch = (async () => {
      tries += 1
      return streamOf("", 404)
    }) as unknown as typeof fetch
    await expect(client.fetchQuery(query("removed"))).rejects.toThrow("404")
    expect(tries).toBe(1)
  })

  // Bug: an earlier run whose replay read fails on the service after the
  // clock is left out of the chat for good, with no "could not load" line.
  test("a stream that closes after only the clock is read again, and fails after its tries", async () => {
    let tries = 0
    globalThis.fetch = (async () => {
      tries += 1
      return streamOf(sse({ type: "clock", now: 1 } as { type: string }))
    }) as unknown as typeof fetch
    const failure = await new QueryClient()
      .fetchQuery(query("r1"))
      .catch((error: unknown) => error)
    expect(tries).toBe(endedRunTries)
    expect(failure).not.toBeInstanceOf(SessionGoneError)
  })
})

describe("chainSource send", () => {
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
