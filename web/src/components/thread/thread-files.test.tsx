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
// A fault keeps the last data: a final one stops the poll, another one slows
// it as an answer does, so 20 pending files never ask 20 times a second.
test("a pending file shows once the Mac sends it", async () => {
  const answers: (() => Response)[] = []
  let reads = 0
  const client = makeProtocolClient(async () => {
    reads += 1
    const next = answers.shift()
    if (next === undefined) throw new Error("No answer.")
    return next()
  })
  const pending = () =>
    Response.json(
      { code: "file_pending", message: "Not yet." },
      { status: 404 },
    )
  const queries = new QueryClient()
  const options = fileQueryOptions(client, "thread", file)
  // The poll of the query is this rule, so the checks below are its poll.
  expect(options.refetchInterval).toBe(filePollMs)
  const read = () => queries.fetchQuery(options).catch(() => null)
  const pollOf = () => {
    const state = queries.getQueryState(options.queryKey)
    if (state === undefined) throw new Error("No query.")
    return filePollMs({ state })
  }
  try {
    answers.push(pending)
    expect(await read()).toEqual({ state: "pending" })
    expect(pollOf()).toBe(FILE_POLL.firstMs)

    // A fault of the network or the source: the wait still doubles.
    answers.push(() => new Response("down", { status: 502 }))
    expect(await read()).toBeNull()
    expect(pollOf()).toBe(FILE_POLL.firstMs * 2)
    answers.push(() => {
      throw new TypeError("Failed to fetch")
    })
    expect(await read()).toBeNull()
    expect(pollOf()).toBe(FILE_POLL.firstMs * 4)

    // A read of a pending file asks the source again, and held bytes stay.
    answers.push(() => new Response(new Uint8Array([1, 2, 3])))
    expect((await read())?.state).toBe("held")
    expect(pollOf()).toBe(false)
    expect((await read())?.state).toBe("held")
    expect(reads).toBe(4)
  } finally {
    queries.clear()
  }

  // A final fault stops the poll: the sign-in, or a file the hub does not know.
  for (const [status, code] of [
    [401, "signin_required"],
    [403, "credential_kind"],
    [404, "attachment_unknown"],
  ] as const) {
    const fresh = new QueryClient()
    try {
      answers.push(pending, () =>
        Response.json({ code, message: "No." }, { status }),
      )
      await fresh.fetchQuery(options)
      await fresh.fetchQuery(options).catch(() => null)
      const state = fresh.getQueryState(options.queryKey)
      if (state === undefined) throw new Error("No query.")
      expect(state.data).toEqual({ state: "pending" })
      expect(filePollMs({ state })).toBe(false)
    } finally {
      fresh.clear()
    }
  }
})
