import { expect, test } from "bun:test"

import { sseMessages, type SseMessage } from "./sse"

/** The messages of a body sent in `chunks`. */
async function read(chunks: string[]): Promise<SseMessage[]> {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return Array.fromAsync(sseMessages(body))
}

// The bug: a source that ends its lines with a lone CR, as the SSE standard
// allows, sends messages that the list never reads, so its rows stay stale.
test("a line that ends with a lone CR ends the line", async () => {
  const thread = { event: "thread", id: "1", data: '{"seq":1}' }
  const list = { event: "live", id: null, data: "{}" }
  expect(
    await read([
      'event: thread\rid: 1\rdata: {"seq":1}\r\revent: live\r',
      "data: {}\r\r",
    ]),
  ).toEqual([thread, list])
  // A CRLF cut between two chunks is one line end, not two.
  expect(
    await read(["event: thread\r", '\nid: 1\r\ndata: {"seq":1}\r', "\n\r\n"]),
  ).toEqual([thread])
})
