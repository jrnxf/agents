import { QueryClient } from "@tanstack/react-query"
import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import {
  FILE_POLL,
  filePollMs,
  fileQueryOptions,
  ThreadFileView,
} from "./thread-files"
import { makeProtocolClient, ProtocolError } from "@/api/protocol-client"

const file = {
  id: "a".repeat(64),
  name: "photo.png",
  kind: "image" as const,
  bytes: 2048,
}

const answering = (status: number, body: unknown) =>
  makeProtocolClient(async () => Response.json(body, { status }))

// The bug: a file that an entry names and that the Mac has not sent to the
// hub yet shows as a broken image, so the phone cannot tell it from a file
// that is gone (hub copy issue 11).
test("a file that the Mac has not sent shows as missing on the screen", async () => {
  const pending = await answering(404, {
    code: "file_pending",
    message: "Not yet.",
  }).attachmentFile(file.id, true)
  expect(pending).toEqual({ state: "pending" })
  const html = renderToStaticMarkup(
    <ThreadFileView file={file} found={pending} />,
  )
  expect(html).toContain("On the Mac. Not copied yet.")
  expect(html).toContain("photo.png")

  // Any other 404 is no file on its way.
  const unknown = await answering(404, {
    code: "attachment_unknown",
    message: "No such file.",
  })
    .attachmentFile(file.id, true)
    .catch((error: unknown) => error)
  expect(unknown).toBeInstanceOf(ProtocolError)
})

// The bug: the read kept a pending answer for good, so the chip said "Not
// copied yet" after the Mac sent the file. A pending answer is stale and
// polled, so the file shows once it comes. Held bytes are never read again.
test("a pending file shows once the Mac sends it", async () => {
  let reads = 0
  const client = makeProtocolClient(async () => {
    reads += 1
    if (reads === 1) {
      return Response.json(
        { code: "file_pending", message: "Not yet." },
        { status: 404 },
      )
    }
    return new Response(new Uint8Array([1, 2, 3]))
  })
  const queries = new QueryClient()
  const options = fileQueryOptions(client, "thread", file)
  // The wait before the next read, from the cached answer.
  const pollOf = () => {
    const state = queries.getQueryState(options.queryKey)
    if (state === undefined) throw new Error("No query.")
    return filePollMs({ state })
  }
  try {
    expect((await queries.fetchQuery(options)).state).toBe("pending")
    expect(pollOf()).toBe(FILE_POLL.firstMs)
    // A read of a pending file asks the source again.
    expect((await queries.fetchQuery(options)).state).toBe("held")
    expect(pollOf()).toBe(false)
    // A read of held bytes does not.
    expect((await queries.fetchQuery(options)).state).toBe("held")
    expect(reads).toBe(2)
  } finally {
    queries.clear()
  }
})
