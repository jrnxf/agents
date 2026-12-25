// Bug: a phone that stops reading holds its socket on the hub for good, so
// many quiet phones use up the sockets of the hub. A live stream keeps the
// idle timeout of its socket on, at the write deadline of 60s, and each way
// that it closes sets the short timeout. That Bun then closes the socket is
// measured in PR 703.

import { CLOSED_IDLE_SECONDS } from "@jrnxf/tiller/chat/server"
import { expect, test } from "bun:test"
import { once } from "node:events"
import { createBrotliDecompress } from "node:zlib"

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

// Bug: a compressed stream holds a live frame in its encoder until more
// frames fill a buffer, so a new thread shows on a phone late. Each frame
// that is ready goes out, and the end of the stream decodes whole.
test("a compressed stream hands a live frame over before the next one", async () => {
  const next = Promise.withResolvers<void>()
  async function* live(): AsyncGenerator<string, void> {
    yield "event: a\ndata: 1\n\n"
    await next.promise
    yield "event: b\ndata: 2\n\n"
  }
  const request = new Request("http://hub.test/v1/threads/events", {
    headers: { "Accept-Encoding": "gzip, br" },
  })
  const stream = pullStream(request, null, live, (error) => {
    throw error
  })
  expect(stream.response.headers.get("Content-Encoding")).toBe("br")
  const reader = stream.response.body?.getReader()
  if (reader === undefined) throw new Error("The stream has no body.")
  const decoder = createBrotliDecompress()
  const decoded: Buffer[] = []
  decoder.on("data", (chunk: Buffer) => decoded.push(chunk))
  const text = () => Buffer.concat(decoded).toString()
  async function readUntil(want: string): Promise<void> {
    while (!text().includes(want)) {
      const { done, value } = (await reader?.read()) ?? { done: true }
      if (done === true || value === undefined) {
        throw new Error(`The body ended before ${JSON.stringify(want)}.`)
      }
      await new Promise<void>((resolve) =>
        decoder.write(value, () => resolve()),
      )
    }
  }

  await readUntil("data: 1")
  next.resolve()
  await readUntil("data: 2")
  const rest: Uint8Array[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    rest.push(value)
  }
  const ended = once(decoder, "end")
  decoder.end(Buffer.concat(rest))
  await ended
  expect(text()).toBe("event: a\ndata: 1\n\nevent: b\ndata: 2\n\n")
})
