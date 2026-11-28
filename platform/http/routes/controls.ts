import { z } from "zod"

import { createCanceller, CancelError } from "../../controls/cancel"
import { createSteerer, SteerError } from "../../controls/steer"
import type { Db } from "../../db/pool"
import type { Executor } from "../../runs/executor"
import type {
  CancelRunResponse,
  RemoveSteerResponse,
  SteerRunResponse,
} from "../api-types"
import { HttpError, json, type Route } from "../router"
import { parseBody, readBody, toApiRun, uuidPattern } from "./runs"

const steerBody = z.strictObject({ text: z.string() })

function runId(params: Record<string, string>): string {
  const id = params.id ?? ""
  if (!uuidPattern.test(id)) {
    throw new HttpError(404, "not_found", `No run with id "${id}".`)
  }
  return id
}

function steerHttpError(error: SteerError): HttpError {
  switch (error.reason) {
    case "bad_request":
      return new HttpError(400, "bad_request", error.message)
    case "not_found":
      return new HttpError(404, "not_found", error.message)
    case "not_live":
    case "read":
    case "dropped":
      return new HttpError(409, "conflict", error.message)
  }
}

// The controls of a live run (spec 5.8, 5.14). Retry adds its route here.
// The Origin and Content-Type checks of every POST and DELETE are in
// guards.ts.
export function controlRoutes(deps: { db: Db; executor: Executor }): Route[] {
  const canceller = createCanceller(deps)
  const steerer = createSteerer(deps)
  return [
    {
      method: "POST",
      path: "/api/runs/:id/cancel",
      handler: async ({ params }) => {
        const id = runId(params)
        try {
          const run = await canceller.cancel(id)
          const body: CancelRunResponse = { run: toApiRun(run) }
          return json(body)
        } catch (error) {
          if (error instanceof CancelError) {
            throw error.reason === "not_found"
              ? new HttpError(404, "not_found", error.message)
              : new HttpError(409, "conflict", error.message)
          }
          throw error
        }
      },
    },
    {
      method: "POST",
      path: "/api/runs/:id/steer",
      handler: async ({ params, request }) => {
        const id = runId(params)
        const { text } = parseBody(steerBody, await readBody(request))
        try {
          const body: SteerRunResponse = await steerer.steer(id, text)
          return json(body)
        } catch (error) {
          if (error instanceof SteerError) throw steerHttpError(error)
          throw error
        }
      },
    },
    {
      // The steer id is in the path, because one run can hold several
      // queued steers and a DELETE has no body to name one.
      method: "DELETE",
      path: "/api/runs/:id/steer/:steerId",
      handler: async ({ params }) => {
        const id = runId(params)
        const steerId = params.steerId ?? ""
        if (!uuidPattern.test(steerId)) {
          throw new HttpError(
            404,
            "not_found",
            `No steer with id "${steerId}".`
          )
        }
        try {
          await steerer.remove(id, steerId)
          const body: RemoveSteerResponse = { id: steerId, state: "removed" }
          return json(body)
        } catch (error) {
          if (error instanceof SteerError) throw steerHttpError(error)
          throw error
        }
      },
    },
  ]
}
