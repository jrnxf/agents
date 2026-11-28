import { randomBytes } from "node:crypto"

import type { Registry } from "@/platform/registry"

import type { Json } from "../../runtime/events"
import type { Db } from "../../db/pool"
import { RunRejectedError, type Executor } from "../../runs/executor"
import {
  checkInput,
  deliver,
  validateDeliveryId,
  verifySignature,
  webhookTrigger,
} from "../../triggers/webhook"
import type { RunResponse } from "../api-types"
import { HttpError, json, type Route } from "../router"
import { readRawBody, toApiRun } from "./runs"

// A run that the executor rejects as not startable answers like an unknown
// agent, as before.
const notFound = () => new HttpError(404, "not_found", "Not found.")

const unauthorized = () =>
  new HttpError(
    401,
    "unauthorized",
    "The signature is missing or does not match."
  )

// The header of an agent that has no webhook trigger. The name is the default
// of `webhook()`, and no signature can match here anyway.
const defaultSignatureHeader = "x-signature-256"

// A secret for the check of a request to an agent without one. It is random
// for each process and never leaves it.
const unknownSecret = randomBytes(32).toString("hex")

export function hookRoutes(deps: {
  registry: Registry
  db: Db
  executor: Executor
  webhookSecrets: Readonly<Record<string, string>>
}): Route[] {
  return [
    {
      method: "POST",
      path: "/hooks/:agent",
      // A sender is not a browser and has no Origin. The signature proves the
      // sender. The Host check and the JSON content type still apply.
      exemptOrigin: true,
      handler: async ({ request, params }) => {
        const agentId = params.agent ?? ""
        const agent = deps.registry.getAgent(agentId)
        const trigger = agent && webhookTrigger(agent)
        const secret = Object.hasOwn(deps.webhookSecrets, agentId)
          ? deps.webhookSecrets[agentId]
          : undefined

        // The raw bytes are signed, so they are checked before any parse. A
        // request without a valid signature gets one answer for every agent
        // id, whether the agent exists, has a webhook trigger or has a secret,
        // so a stranger cannot learn which ids exist. The check runs against a
        // secret that nobody knows when the agent has none, so the time is the
        // same too. An agent that is not real never gets past this line.
        const raw = await readRawBody(request)
        const real = trigger !== undefined && secret !== undefined
        const signed = verifySignature(
          real ? secret : unknownSecret,
          raw,
          request.headers.get(
            trigger?.signatureHeader ?? defaultSignatureHeader
          )
        )
        if (!signed || !real) throw unauthorized()

        const deliveryId = validateDeliveryId(
          trigger,
          request.headers.get(trigger.deliveryIdHeader)
        )
        if (typeof deliveryId !== "string") {
          throw new HttpError(400, "bad_request", deliveryId.message)
        }

        let body: unknown
        try {
          body = JSON.parse(new TextDecoder().decode(raw))
        } catch {
          throw new HttpError(400, "bad_request", "The body is not valid JSON.")
        }
        const problem = checkInput(trigger, body)
        if (problem?.kind === "bad_input") {
          throw new HttpError(400, "bad_request", problem.message)
        }

        try {
          const result = await deliver({
            db: deps.db,
            executor: deps.executor,
            agentId,
            deliveryId,
            // Stored as sent. The schema checked it and did not change it.
            input: body as Json,
          })
          if (result.kind === "in_progress") {
            throw new HttpError(
              409,
              "conflict",
              "This delivery is still being handled. Send it again in a moment.",
              { "Retry-After": "1" }
            )
          }
          if (result.kind === "started") {
            // 202: the run is queued and has not run yet.
            const out: RunResponse = { run: toApiRun(result.run) }
            return json(out, { status: 202 })
          }
          // 200: the delivery is known. Nothing new started.
          const out: RunResponse = { run: toApiRun(result.run) }
          return json(out, { status: 200 })
        } catch (error) {
          if (error instanceof RunRejectedError) {
            throw error.reason === "closed"
              ? new HttpError(503, "unavailable", error.message)
              : notFound()
          }
          throw error
        }
      },
    },
  ]
}
