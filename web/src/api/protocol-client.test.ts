import { SessionGoneError } from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"

import { makeProtocolClient, ProtocolError } from "./protocol-client"

function answer(status: number, body: unknown) {
  return makeProtocolClient(async () => Response.json(body, { status }))
    .thread("t1")
    .subscribe(null, new AbortController().signal)
    [Symbol.asyncIterator]()
    .next()
}

describe("the stream of a thread", () => {
  // Bug: any 404 of a stream read as "the thread is gone", so a wrong path
  // or a proxy answer closed the thread for good.
  test("only thread_unknown means the thread is gone", async () => {
    await expect(
      answer(404, { code: "thread_unknown", message: "No such thread." }),
    ).rejects.toBeInstanceOf(SessionGoneError)
    const other = await answer(404, {
      code: "not_found",
      message: "No such path.",
    }).catch((error: unknown) => error)
    expect(other).toBeInstanceOf(ProtocolError)
    expect(other).not.toBeInstanceOf(SessionGoneError)
  })
})
