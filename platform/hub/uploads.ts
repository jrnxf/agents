// The two file paths of a device on the hub (hub copy spec 5.10, issue 11),
// in the shape of the same paths on the runner (thread protocol spec 5.9),
// so the client sends a file to either source with one function.
//
// - `POST /v1/attachments?name=`: the bytes of a file. The id is the SHA-256
//   of the bytes, which the hub finds itself. The store checks the size
//   before it keeps a byte, and keeps the file under its id only after the
//   last byte: a temp file, then a rename. The same bytes again answer the
//   same id and write nothing, but move the time of the last put, so the
//   sweep keeps a file 24h after each put (issue 11, item 5).
// - `GET /v1/attachments/:id`: the bytes of a file that the hub holds. A
//   file that an entry names and that the Mac has not sent yet answers 404
//   `file_pending`, so the screen can say why it is missing.
//
// The name is data for the row and the answer, never a path. No part of a
// request but a checked 64-hex id reaches the file store.

import { isFileId, REFUSAL } from "@jrnxf/tiller/chat/protocol"
import { nameBreaksLine, nameHasSeparator } from "@jrnxf/tiller/chat/server"

import { attachmentLimits } from "../attachments/limits"
import { entryNamesFile } from "../db/hub-files"
import { HubFileRefused, type HubFileStore } from "./files"

import type { HubFileRow } from "../db/hub-files"
import type { Db } from "../db/pool"

/** The answer of an upload: the reference of the protocol (spec 5.9). */
export type DeviceAttachment = {
  id: string
  name: string
  kind: "image" | "file"
  bytes: number
  mediaType: string | null
}

/**
 * A refusal, with the codes of the same path on the runner, so a client
 * reads one set of codes from either source.
 */
export class DeviceFileProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = "DeviceFileProblem"
  }
}

/** The rule of a name on the runner: the runner takes the file with it. */
function nameIsValid(name: string): boolean {
  const length = [...name].length
  return (
    length >= 1 &&
    length <= attachmentLimits.nameLength &&
    !nameHasSeparator(name) &&
    !nameBreaksLine(name)
  )
}

function attachmentOf(row: HubFileRow, name: string): DeviceAttachment {
  const image = row.mediaType.startsWith("image/")
  return {
    id: row.sha256,
    name,
    kind: image ? "image" : "file",
    bytes: row.bytes,
    mediaType: image ? row.mediaType : null,
  }
}

function problemOf(error: HubFileRefused): DeviceFileProblem {
  switch (error.status) {
    case 413:
      return new DeviceFileProblem(
        413,
        error.limit === "image" ? "image_too_large" : "file_too_large",
        error.message,
      )
    case 408:
      return new DeviceFileProblem(408, "timeout", error.message)
    case 503:
      return new DeviceFileProblem(503, "unavailable", error.message)
    case 507:
      return new DeviceFileProblem(507, "insufficient_storage", error.message)
    default:
      return new DeviceFileProblem(400, "body_invalid", error.message)
  }
}

/**
 * Keeps the bytes of a device. `aborted` tells a body that the device
 * dropped: no fault of the hub, so the caller logs nothing.
 */
export async function uploadDeviceFile(
  store: HubFileStore,
  request: {
    name: string
    contentLength: string | null
    body: ReadableStream<Uint8Array> | null
  },
  aborted: () => boolean,
): Promise<{ attachment: DeviceAttachment; written: boolean }> {
  const { name } = request
  if (!nameIsValid(name)) {
    throw new DeviceFileProblem(
      400,
      "name_invalid",
      `A name has 1 to ${attachmentLimits.nameLength} characters, with no "/" or "\\" and no control character, line separator or bidi control.`,
    )
  }
  const header = request.contentLength
  if (header === null) {
    throw new DeviceFileProblem(
      411,
      "length_required",
      "The upload needs a Content-Length.",
    )
  }
  const length = /^\d+$/.test(header) ? Number(header) : Number.NaN
  if (!Number.isSafeInteger(length)) {
    throw new DeviceFileProblem(
      400,
      "body_invalid",
      "The Content-Length is not a number.",
    )
  }
  try {
    const { row, written } = await store.upload({
      length,
      body: request.body,
      name,
    })
    return { attachment: attachmentOf(row, name), written }
  } catch (error) {
    if (error instanceof HubFileRefused) throw problemOf(error)
    if (aborted() || (error instanceof Error && error.name === "AbortError")) {
      throw new DeviceFileProblem(
        400,
        "body_invalid",
        "The body ended before its Content-Length.",
      )
    }
    throw error
  }
}

/**
 * The file of an id. A file that an entry names and the hub does not hold
 * yet is `file_pending`. Any other id is `attachment_unknown`.
 */
export async function openDeviceFile(
  db: Db,
  store: HubFileStore,
  id: string,
): Promise<{ attachment: DeviceAttachment; file: Bun.BunFile }> {
  if (!isFileId(id)) throw unknown()
  const opened = await store.open(id)
  if (opened !== null) {
    const { row, file } = opened
    return { attachment: attachmentOf(row, row.name ?? id), file }
  }
  if (await entryNamesFile(db, id)) {
    throw new DeviceFileProblem(
      404,
      REFUSAL.filePending,
      "The Mac has not sent this file to the hub yet.",
    )
  }
  throw unknown()
}

const unknown = () =>
  new DeviceFileProblem(
    404,
    REFUSAL.attachmentUnknown,
    "The hub holds no such file.",
  )
