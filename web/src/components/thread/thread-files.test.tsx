import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { ThreadFileView } from "./thread-files"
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
