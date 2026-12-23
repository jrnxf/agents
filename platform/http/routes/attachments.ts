// The upload and the read of an attachment (interactive session spec 4.3,
// 6.1). The upload takes the bytes of any content type with a
// Content-Length, and the store stops at the limit of its kind. The read
// sends a file back so that it never runs on the origin of the app: an image
// with the type that its bytes show, any other file as a download, both with
// nosniff and a sandbox CSP.

import {
  disposition,
  nameBreaksLine,
  nameHasSeparator,
} from "@jrnxf/agents/chat/server"

import { attachmentLimits } from "../../attachments/limits"
import { UploadError, type AttachmentStore } from "../../attachments/store"
import { getAttachment, type AttachmentRecord } from "../../db/attachments"
import {
  DeviceFileProblem,
  openDeviceFile,
  uploadDeviceFile,
} from "../../hub/uploads"
import { HttpError, json, type Route } from "../router"
import { uuidPattern } from "./runs"

import type { AttachmentError } from "../../attachments/service"
import type { Db } from "../../db/pool"
import type { HubFileStore } from "../../hub/files"
import type {
  ApiAttachment,
  ApiErrorCode,
  UploadAttachmentResponse,
} from "../api-types"

export function toApiAttachment(record: AttachmentRecord): ApiAttachment {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    mediaType: record.mediaType,
    bytes: record.bytes,
    width: record.width,
    height: record.height,
    removed: record.removedAt !== null,
  }
}

/** A refused claim of a send (spec 6.1): 400 for an id twice, else 409. */
export function attachmentHttpError(error: AttachmentError): HttpError {
  return error.reason === "bad_request"
    ? new HttpError(400, "bad_request", error.message)
    : new HttpError(409, error.reason, error.message)
}

const uploadCodes: Record<UploadError["status"], ApiErrorCode> = {
  400: "bad_request",
  413: "payload_too_large",
  422: "unprocessable_entity",
  507: "insufficient_storage",
}

// The bytes come from the owner. These headers keep an HTML or an SVG file
// from running a script on the origin of the app.
const readHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  // The bytes of an id never change.
  "Cache-Control": "private, max-age=86400, immutable",
}

export function attachmentRoutes(deps: {
  db: Db
  store: AttachmentStore
}): Route[] {
  const { db, store } = deps
  return [
    {
      method: "POST",
      path: "/api/attachments",
      acceptsBytes: true,
      async handler({ request, url }) {
        const name = url.searchParams.get("name") ?? ""
        if (name === "") {
          throw new HttpError(
            400,
            "bad_request",
            "The upload needs a name: ?name=<file name>.",
          )
        }
        if ([...name].length > attachmentLimits.nameLength) {
          throw new HttpError(
            400,
            "bad_request",
            `The name is longer than ${attachmentLimits.nameLength} characters.`,
          )
        }
        // The runner refuses a name with a path separator, so a file of
        // the hub could not go to the runner with its name.
        if (nameHasSeparator(name)) {
          throw new HttpError(400, "bad_request", "The name holds a / or a \\.")
        }
        // The UI shows the name as text, and a line break in it would
        // look like a second line. The runner takes the same names.
        if (nameBreaksLine(name)) {
          throw new HttpError(
            400,
            "bad_request",
            "The name holds a control character, line separator or bidi control.",
          )
        }
        const header = request.headers.get("content-length")
        if (header === null) {
          throw new HttpError(
            411,
            "length_required",
            "The upload needs a Content-Length.",
          )
        }
        const length = /^\d+$/.test(header) ? Number(header) : Number.NaN
        if (!Number.isSafeInteger(length)) {
          throw new HttpError(
            400,
            "bad_request",
            "The Content-Length is not a number.",
          )
        }
        if (length === 0 || request.body === null) {
          throw new HttpError(400, "bad_request", "The file is empty.")
        }
        try {
          const record = await store.upload({
            name,
            length,
            body: request.body,
          })
          const body: UploadAttachmentResponse = {
            attachment: toApiAttachment(record),
          }
          return json(body, { status: 201 })
        } catch (error) {
          if (error instanceof UploadError) {
            throw new HttpError(
              error.status,
              uploadCodes[error.status],
              error.message,
            )
          }
          throw error
        }
      },
    },
    {
      method: "GET",
      path: "/api/attachments/:id",
      async handler({ params }) {
        const id = params.id ?? ""
        const record = uuidPattern.test(id) ? await getAttachment(db, id) : null
        const file = store.file(id)
        if (
          record === null ||
          record.removedAt !== null ||
          !(await file.exists())
        ) {
          throw new HttpError(
            404,
            "not_found",
            `No attachment with id "${id}".`,
          )
        }
        const headers: Record<string, string> =
          record.kind === "image" && record.mediaType !== null
            ? {
                ...readHeaders,
                "Content-Type": record.mediaType,
                "Content-Disposition": disposition("inline", record.name),
              }
            : {
                ...readHeaders,
                "Content-Type": "application/octet-stream",
                "Content-Disposition": disposition("attachment", record.name),
              }
        return new Response(file, { headers })
      },
    },
  ]
}

// The answer of a refusal on the protocol paths (thread protocol spec 5.1):
// `{code, message}`, as the runner answers the same paths.
function problem(error: DeviceFileProblem): Response {
  return Response.json(
    { code: error.code, message: error.message },
    { status: error.status, headers: { "Cache-Control": "no-store" } },
  )
}

/**
 * The file paths of a device on the hub (hub copy issue 11), beside the
 * paths of the host. They have no runner mark, so the guard lets only a
 * device credential in: no credential gets 401, and a runner credential
 * gets 403 `credential_kind` (sign-in spec 5.9).
 */
export function hubAttachmentRoutes(deps: {
  db: Db
  store: HubFileStore
}): Route[] {
  const { db, store } = deps
  return [
    {
      method: "POST",
      path: "/v1/attachments",
      acceptsBytes: true,
      async handler({ request, url }) {
        try {
          const { attachment, written } = await uploadDeviceFile(
            store,
            {
              name: url.searchParams.get("name") ?? "",
              contentLength: request.headers.get("content-length"),
              body: request.body,
            },
            () => request.signal.aborted,
          )
          return json({ attachment }, { status: written ? 201 : 200 })
        } catch (error) {
          if (error instanceof DeviceFileProblem) return problem(error)
          throw error
        }
      },
    },
    {
      method: "GET",
      path: "/v1/attachments/:id",
      async handler({ params }) {
        try {
          const { attachment, file } = await openDeviceFile(
            db,
            store,
            params.id ?? "",
          )
          const image =
            attachment.kind === "image" && attachment.mediaType !== null
          return new Response(file, {
            headers: {
              ...readHeaders,
              "Content-Type": image
                ? (attachment.mediaType ?? "")
                : "application/octet-stream",
              "Content-Disposition": disposition(
                image ? "inline" : "attachment",
                attachment.name,
              ),
            },
          })
        } catch (error) {
          if (error instanceof DeviceFileProblem) return problem(error)
          throw error
        }
      },
    },
  ]
}
