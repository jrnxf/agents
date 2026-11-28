import { createCanceller, CancelError } from "../../controls/cancel"
import type { Db } from "../../db/pool"
import type { Executor } from "../../runs/executor"
import type { CancelRunResponse } from "../api-types"
import { HttpError, json, type Route } from "../router"
import { toApiRun, uuidPattern } from "./runs"

// The controls of a live run (spec 5.8). Steer and retry add their routes
// here. The Origin and Content-Type checks of every POST are in guards.ts.
export function controlRoutes(deps: { db: Db; executor: Executor }): Route[] {
  const canceller = createCanceller(deps)
  return [
    {
      method: "POST",
      path: "/api/runs/:id/cancel",
      handler: async ({ params }) => {
        const id = params.id ?? ""
        if (!uuidPattern.test(id)) {
          throw new HttpError(404, "not_found", `No run with id "${id}".`)
        }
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
  ]
}
