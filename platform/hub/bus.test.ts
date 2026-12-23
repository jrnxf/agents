// Bug: a phone that stops reading holds its socket on the hub for good, so
// many quiet phones use up the sockets of the hub. A live stream keeps the
// idle timeout of its socket on, at the write deadline of 60s, and each way
// that it closes sets the short timeout. That Bun then closes the socket is
// measured in PR 703.

import { CLOSED_IDLE_SECONDS } from "@jrnxf/agents/chat/server"
import { expect, test } from "bun:test"

import { LIVE_IDLE_SECONDS, pullStream } from "./bus"

function opened(
  frames: (signal: AbortSignal) => AsyncGenerator<string, void> = quiet,
) {
  const calls: number[] = []
  const abort = new AbortController()
  const request = new Request("http://hub.test/v1/threads/a/events", {
    signal: abort.signal,
  })
  const server = {
    timeout(seen: Request, seconds: number) {
      expect(seen).toBe(request)
      calls.push(seconds)
    },
  }
  // Resolves when the stream asks for its first text, so its frames run.
  const started = Promise.withResolvers<void>()
  async function* begun(signal: AbortSignal): AsyncGenerator<string, void> {
    started.resolve()
    yield* frames(signal)
  }
  const stream = pullStream(request, server, begun, (error) => {
    throw error
  })
  return { calls, abort, stream, started: started.promise }
}

// A stream with no frames: it ends only when the stream closes.
async function* quiet(signal: AbortSignal): AsyncGenerator<string, void> {
  await new Promise((resolve) =>
    signal.addEventListener("abort", resolve, { once: true }),
  )
  yield* []
}

async function* one(): AsyncGenerator<string, void> {
  yield "event: a\ndata: 1\n\n"
}

test("each way a stream closes turns the idle timeout back on", async () => {
  const live = opened()
  const reader = live.stream.response.body?.getReader()
  await live.started
  expect(live.calls).toEqual([LIVE_IDLE_SECONDS])

  // The server ends it (an overflow or a lost credential).
  live.stream.close()
  expect(live.calls).toEqual([LIVE_IDLE_SECONDS, CLOSED_IDLE_SECONDS])
  await reader?.cancel()

  // The client goes away.
  const aborted = opened()
  aborted.abort.abort()
  expect(aborted.calls).toEqual([LIVE_IDLE_SECONDS, CLOSED_IDLE_SECONDS])

  // The reader cancels the body.
  const cancelled = opened()
  await cancelled.stream.response.body?.cancel()
  expect(cancelled.calls).toEqual([LIVE_IDLE_SECONDS, CLOSED_IDLE_SECONDS])

  // The frames end.
  const ended = opened(one)
  expect(await ended.stream.response.text()).toBe("event: a\ndata: 1\n\n")
  expect(ended.calls).toEqual([LIVE_IDLE_SECONDS, CLOSED_IDLE_SECONDS])
})
