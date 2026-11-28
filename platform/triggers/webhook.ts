// The webhook trigger (spec 5.9, 5.13). The sender signs the raw body with
// HMAC-SHA256 and the secret of the agent, and sends the hex digest in a
// header as `sha256=<hex>` (the GitHub scheme). A delivery id in a second
// header makes a repeat harmless.
//
// The signature has no timestamp, because the spec asks for none. A captured
// request can replay only with its own delivery id, and that is a no-op. Its
// protection against a replay ends when the table of ids is cleaned, and V1
// never cleans it.

import { createHmac, timingSafeEqual } from "node:crypto"

import type { Agent, WebhookTrigger } from "../define"
import { claimDelivery, releaseDelivery, setDeliveryRun } from "../db/triggers"
import { getRun, type RunRecord } from "../db/runs"
import type { Db } from "../db/pool"
import type { Executor } from "../runs/executor"
import type { Json } from "../runtime/events"

const prefix = "sha256="
const maxDeliveryIdLength = 200

export function signBody(secret: string, body: Uint8Array): string {
  return prefix + createHmac("sha256", secret).update(body).digest("hex")
}

/** True when `header` is the signature of `body`. Compares in constant time. */
export function verifySignature(
  secret: string,
  body: Uint8Array,
  header: string | null
): boolean {
  if (header === null || !header.startsWith(prefix)) return false
  const given = header.slice(prefix.length)
  // Reject a wrong shape first: timingSafeEqual needs two buffers of one
  // length, and the length of a SHA-256 digest is public.
  if (!/^[0-9a-f]{64}$/i.test(given)) return false
  const expected = createHmac("sha256", secret).update(body).digest()
  return timingSafeEqual(expected, Buffer.from(given, "hex"))
}

export function webhookTrigger(agent: Agent): WebhookTrigger | undefined {
  return agent.triggers.find(
    (item): item is WebhookTrigger => item.kind === "webhook"
  )
}

export type DeliveryProblem = {
  kind: "bad_delivery_id" | "bad_input"
  message: string
}

export type DeliveryResult =
  | { kind: "started"; run: RunRecord }
  | { kind: "repeat"; run: RunRecord }
  | { kind: "in_progress" }

export function validateDeliveryId(
  trigger: WebhookTrigger,
  value: string | null
): string | DeliveryProblem {
  const id = value?.trim() ?? ""
  if (id === "" || id.length > maxDeliveryIdLength) {
    return {
      kind: "bad_delivery_id",
      message: `The header ${trigger.deliveryIdHeader} must hold an id of 1 to ${maxDeliveryIdLength} characters.`,
    }
  }
  return id
}

/** Checks the parsed body against the input schema of the trigger. */
export function checkInput(
  trigger: WebhookTrigger,
  body: unknown
): DeliveryProblem | null {
  if (trigger.input === undefined) return null
  const parsed = trigger.input.safeParse(body)
  if (parsed.success) return null
  const issue = parsed.error.issues[0]
  const where = issue?.path.length ? ` (${issue.path.join(".")})` : ""
  return {
    kind: "bad_input",
    message: `The body does not fit the input of this agent${where}: ${issue?.message ?? "check the fields"}.`,
  }
}

/**
 * Starts the run of a signed, checked delivery, once for each delivery id.
 * The caller has verified the signature and the input.
 */
export async function deliver(deps: {
  db: Db
  executor: Pick<Executor, "submit">
  agentId: string
  deliveryId: string
  input: Json
  log?: (message: string) => void
}): Promise<DeliveryResult> {
  const { db, executor, agentId, deliveryId } = deps
  const log = deps.log ?? ((message: string) => console.warn(message))
  const claim = await claimDelivery(db, agentId, deliveryId)
  if (!claim.claimed) {
    const run = claim.runId === null ? null : await getRun(db, claim.runId)
    // The first request holds the claim and has not set its run yet.
    return run === null ? { kind: "in_progress" } : { kind: "repeat", run }
  }
  let run: RunRecord
  try {
    run = await executor.submit({
      agentId,
      trigger: { kind: "webhook", detail: { deliveryId } },
      input: deps.input,
    })
  } catch (error) {
    // No run started, so the sender may send the same delivery again.
    await releaseDelivery(db, agentId, deliveryId, claim.token)
    throw error
  }
  // The run exists from here on, so the claim stays whatever happens. The
  // delivery id is in the detail of the run, and a repeat finds the run there
  // when the write of the run id fails.
  try {
    await setDeliveryRun(db, agentId, deliveryId, run.id)
  } catch (error) {
    log(
      `The run ${run.id} started, but its delivery id was not stored: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  return { kind: "started", run }
}
