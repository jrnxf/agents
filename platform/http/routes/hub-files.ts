// The two file paths of a runner (hub copy spec 5.10, issue 10). Both take
// the runner credential, and only it: they join the runner paths of the
// guard (sign-in spec 5.9), as the line path did.
//
// - `PUT /v1/runner/files/:sha256`: the bytes of a file that an entry of this
//   runner names. The hub checks the hash and the size before it keeps the
//   file. The same hash again answers 200 with no write.
// - `GET /v1/runner/files/:sha256`: the bytes of a file that a waiting or
//   sent command of this runner names. Each other id answers the same 404,
//   so a runner cannot learn which files the hub holds.
//
// No part of the path but a checked 64-hex id reaches the file store.

import { isFileId } from "@jrnxf/agents/chat/protocol"

import { commandFiles, runnerNamesFile } from "../../db/hub-files"
import { HubFileRefused, type HubFileStore } from "../../hub/files"
import { HttpError, json, type Route, type RouteContext } from "../router"

import type { Db } from "../../db/pool"

/** The path of the files of a runner. */
export const RUNNER_FILES_PATH = "/v1/runner/files/:sha256"

// The bytes are the owner's, and a runner reads them as data.
const readHeaders = {
  "Content-Type": "application/octet-stream",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
  "Cache-Control": "private, no-store",
}

const noFile = () => new HttpError(404, "not_found", "No such file.")

/** The runner of the request. The guard lets only a runner credential in. */
function runnerOf(context: RouteContext): string {
  const runner = context.credential?.runnerId ?? null
  if (context.credential?.kind !== "runner" || runner === null) {
    throw new HttpError(
      401,
      "unauthorized",
      "This path takes a runner credential.",
    )
  }
  return runner
}

/** The id of the path, or a 404 for anything that is not 64 hex. */
function idOf(context: RouteContext): string {
  const id = context.params.sha256
  if (!isFileId(id)) throw noFile()
  return id
}

export function hubFileRoutes(deps: { db: Db; store: HubFileStore }): Route[] {
  const { db, store } = deps
  return [
    {
      method: "PUT",
      path: RUNNER_FILES_PATH,
      runnerPath: true,
      acceptsBytes: true,
      async handler(context) {
        const runner = runnerOf(context)
        const sha256 = idOf(context)
        const header = context.request.headers.get("content-length")
        if (header === null) {
          throw new HttpError(
            411,
            "length_required",
            "The file needs a Content-Length.",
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
        // A runner puts only the files that its own entries name: the runner
        // sends a file after the batch that names it is acked.
        if (!(await runnerNamesFile(db, runner, sha256))) {
          throw new HttpError(
            409,
            "file_unnamed",
            "No entry of this runner names this file.",
          )
        }
        try {
          const { written } = await store.put({
            sha256,
            length,
            body: context.request.body,
          })
          return json({ sha256 }, { status: written ? 201 : 200 })
        } catch (error) {
          if (error instanceof HubFileRefused) {
            throw new HttpError(error.status, error.code, error.message)
          }
          // The runner dropped the put: no fault of the hub, so no dump in
          // the log. The store removed the temp file.
          if (context.request.signal.aborted || isAbort(error)) {
            throw new HttpError(
              400,
              "bad_request",
              "The body ended before its Content-Length.",
            )
          }
          throw error
        }
      },
    },
    {
      method: "GET",
      path: RUNNER_FILES_PATH,
      runnerPath: true,
      async handler(context) {
        const runner = runnerOf(context)
        const sha256 = idOf(context)
        if (!(await commandFiles(db, runner)).has(sha256)) throw noFile()
        const opened = await store.open(sha256)
        if (opened === null) throw noFile()
        return new Response(opened.file, { headers: readHeaders })
      },
    },
  ]
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError"
}
