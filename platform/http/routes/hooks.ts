import { RunRejectedError, type Executor } from "../../runs/executor"
import { receiveDelivery, type ReceiveOutcome } from "../../triggers/webhook"
import { HttpError, json, type Route } from "../router"
import { readRawBody, toApiRun } from "./runs"

import type { Db } from "../../db/pool"
import type { Registry } from "../../registry"
import type {
  IgnoredDeliveryResponse,
  RunResponse,
  WaitingDeliveryResponse,
} from "../api-types"

// A run that the executor rejects as not startable answers like an unknown
// agent, as before. A broken agent and a closing service answer 503 instead:
// the same delivery can pass later, and only a signed one gets this far.
const notFound = () => new HttpError(404, "not_found", "Not found.")

function answer(outcome: ReceiveOutcome): Response {
  switch (outcome.kind) {
    case "rejected":
      throw outcome.reason === "unauthorized"
        ? new HttpError(401, "unauthorized", outcome.message)
        : new HttpError(400, "bad_request", outcome.message)
    case "busy":
      throw new HttpError(
        409,
        "conflict",
        "This delivery is still being handled. Send it again in a moment.",
        { "Retry-After": "1" },
      )
    case "ignored": {
      const out: IgnoredDeliveryResponse = { ignored: true }
      return json(out, { status: 200 })
    }
    case "waiting": {
      const out: WaitingDeliveryResponse = { waiting: true }
      return json(out, { status: 202 })
    }
    case "started":
    case "repeat": {
      // 202: the run is queued and has not run yet. 200: the delivery is
      // known, and nothing new started.
      const out: RunResponse = { run: toApiRun(outcome.run) }
      return json(out, { status: outcome.kind === "started" ? 202 : 200 })
    }
  }
}

export function hookRoutes(deps: {
  registry: Registry
  db: Db
  executor: Executor
  webhookSecrets: Readonly<Record<string, string>>
  ownerLogin?: string
  log?: (message: string) => void
}): Route[] {
  return [
    {
      method: "POST",
      path: "/hooks/:agent",
      // A sender is not a browser and has no Origin. The signature proves the
      // sender. The Host check and the JSON content type still apply.
      exemptOrigin: true,
      handler: async ({ request, params }) => {
        const body = await readRawBody(request)
        try {
          return answer(
            await receiveDelivery(deps, {
              agentId: params.agent ?? "",
              headers: request.headers,
              body,
              receivedAt: new Date(),
            }),
          )
        } catch (error) {
          if (error instanceof RunRejectedError) {
            throw error.reason === "closed" ||
              error.reason === "missing_env" ||
              error.reason === "not_installed" ||
              error.reason === "unavailable"
              ? new HttpError(503, "unavailable", error.message)
              : notFound()
          }
          throw error
        }
      },
    },
  ]
}
