// The webhook trigger (spec 5.9, 5.13). The sender signs the raw body with
// HMAC-SHA256 and the secret of the agent, and sends the hex digest in a
// header as `sha256=<hex>` (the GitHub scheme). A delivery id in a second
// header makes a repeat harmless. `receiveDelivery` holds the receive steps
// (M2 spec 5.2) for each way that a delivery arrives.
//
// The signature has no timestamp, because the spec asks for none. A captured
// request can replay only with its own delivery id, and that is a no-op. Its
// protection against a replay ends when the table of ids is cleaned, and V1
// never cleans it.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

import { getRun, type RunRecord } from "../db/runs"
import { insertLabelWait, watchSpec } from "../db/ticket-watches"
import { claimDelivery, releaseDelivery, setDeliveryRun } from "../db/triggers"
import {
  isGroupedInput,
  readIssueLabelEvent,
  type IssueLabelOptions,
} from "../define/triggers"
import { ticketAgentOf, webhookAgents, type Registry } from "../registry"
import { readyLabels } from "../tickets/ready"

import type { Json } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { Agent, WebhookTrigger } from "../define"
import type { Executor } from "../runs/executor"

const prefix = "sha256="
const maxDeliveryIdLength = 200

// The header of an agent that has no webhook trigger. The name is the default
// of `webhook()`, and no signature can match here anyway.
const defaultSignatureHeader = "x-signature-256"

// A secret for the check of a delivery to an agent without one. It is random
// for each process and never leaves it.
const unknownSecret = randomBytes(32).toString("hex")

function warn(message: string): void {
  console.warn(message)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// A sender can choose an agent id and a delivery id with no signature. The log
// takes one only in this shape, so no sender can add words to a line.
const loggable = /^[A-Za-z0-9._:-]{1,200}$/

/**
 * The line of one outcome (M2 spec 5.2). It takes the two ids and the outcome,
 * and no body, no other header and no secret.
 */
function outcomeLine(
  agentId: string,
  deliveryId: string | null,
  outcome: ReceiveOutcome["kind"] | "error",
): string {
  return `Delivery: agent ${shownId(agentId)}, id ${shownId(deliveryId ?? "")}, outcome ${outcome}.`
}

// An id goes into the log only when it has a safe form.
function shownId(id: string): string {
  return loggable.test(id) ? id : "(not shown)"
}

export function signBody(secret: string, body: Uint8Array): string {
  return prefix + createHmac("sha256", secret).update(body).digest("hex")
}

/** True when `header` is the signature of `body`. Compares in constant time. */
export function verifySignature(
  secret: string,
  body: Uint8Array,
  header: string | null,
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
    (item): item is WebhookTrigger => item.kind === "webhook",
  )
}

export type DeliveryProblem = {
  kind: "bad_delivery_id" | "bad_input"
  message: string
}

/**
 * What happened to a delivery (M2 spec 5.2). The caller answers the sender or
 * the queue from it. A failure that a later try can pass, such as a database
 * that is down or a service that is stopping, is a thrown error instead.
 */
export type ReceiveOutcome =
  | { kind: "started"; run: RunRecord }
  // The delivery id is known. Nothing new started.
  | { kind: "repeat"; run: RunRecord }
  // `select` returned null. No run, and nothing is stored.
  | { kind: "ignored" }
  // The label of an issue waits for the dispatcher, which starts the run
  // when the issue stays lone (ticket loop spec 5.2.1).
  | { kind: "waiting" }
  // The same delivery gets the same answer each time. `message` is for the
  // sender. It can name a field of the body, so a log line takes `reason`.
  | {
      kind: "rejected"
      reason:
        | DeliveryProblem["kind"]
        // A bad signature, an unknown agent, or one with no secret or no
        // webhook trigger. They are one reason, so no answer tells them apart.
        | "unauthorized"
        | "bad_json"
        | "select_failed"
      message: string
    }
  // The first request of this delivery has not set its run yet.
  | { kind: "busy" }

export type DeliveryResult = Extract<
  ReceiveOutcome,
  { kind: "started" | "repeat" | "busy" }
>

export function validateDeliveryId(
  trigger: WebhookTrigger,
  value: string | null,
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
  body: unknown,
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
 * The last of the receive steps: starts the run of a signed, checked
 * delivery, once for each delivery id.
 */
export async function deliver(deps: {
  db: Db
  executor: Pick<Executor, "submit">
  agentId: string
  deliveryId: string
  event?: string | null
  input: Json
  groupKey?: string
  /** The issue that the pull request of the run closes (M4 6.13). */
  issue?: number
  /** The repository of the run, from the issue of the event (M4 6.15). */
  repository?: string
  log?: (message: string) => void
}): Promise<DeliveryResult> {
  const { db, executor, agentId, deliveryId } = deps
  const log = deps.log ?? warn
  const claim = await claimDelivery(db, agentId, deliveryId)
  if (!claim.claimed) {
    const run = claim.runId === null ? null : await getRun(db, claim.runId)
    // The first request holds the claim and has not set its run yet.
    return run === null ? { kind: "busy" } : { kind: "repeat", run }
  }
  let run: RunRecord
  try {
    run = await executor.submit({
      agentId,
      trigger: {
        kind: "webhook",
        detail: { deliveryId, event: deps.event ?? null },
      },
      input: deps.input,
      groupKey: deps.groupKey,
      ...(deps.issue === undefined ? {} : { issue: deps.issue }),
      ...(deps.repository === undefined ? {} : { repository: deps.repository }),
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
      `The run ${run.id} started, but its delivery id was not stored: ${errorText(error)}`,
    )
  }
  return { kind: "started", run }
}

type ReceiveDeps = {
  registry: Pick<Registry, "agents">
  db: Db
  executor: Pick<Executor, "submit">
  webhookSecrets: Readonly<Record<string, string>>
  /** `GITHUB_OWNER_LOGIN`, for the `select` of a trigger that needs it. */
  ownerLogin?: string
  log?: (message: string) => void
}

type Delivery = {
  /** The name in the route: an agent id, or a source of many agents. */
  agentId: string
  headers: Headers
  // The bytes as sent: the signature covers them.
  body: Uint8Array
  receivedAt: Date
}

// The outcome of one delivery that went to many agents. A run that started
// wins over a repeat, and a busy agent wins over both, so the sender tries
// again and the agents that took it see a repeat then. Only when every agent
// rejects it does the sender see a rejection.
const outcomeRank: Record<ReceiveOutcome["kind"], number> = {
  busy: 5,
  started: 4,
  waiting: 3,
  repeat: 2,
  ignored: 1,
  rejected: 0,
}

function combine(outcomes: readonly ReceiveOutcome[]): ReceiveOutcome {
  let best = outcomes[0]
  for (const outcome of outcomes) {
    if (
      best === undefined ||
      outcomeRank[outcome.kind] > outcomeRank[best.kind]
    ) {
      best = outcome
    }
  }
  if (best === undefined) throw new Error("A delivery reached no agent.")
  return best
}

/**
 * The receive steps (M2 spec 5.2, 5.3): signature, delivery id, JSON, then for
 * each agent of the route: schema, `select`, claim, run. The caller limits the
 * size of the body. Each agent gets one log line with its outcome, or with
 * `error` when its steps throw. A delivery that fails before the agents gets
 * one line with the name of the route.
 */
export async function receiveDelivery(
  deps: ReceiveDeps,
  delivery: Delivery,
): Promise<ReceiveOutcome> {
  const log = deps.log ?? warn
  const { agentId: name, headers } = delivery
  const targets = webhookAgents(deps.registry, name)
  const first = targets[0]?.trigger
  const secret = Object.hasOwn(deps.webhookSecrets, name)
    ? deps.webhookSecrets[name]
    : undefined
  // The route names no agent with a webhook trigger, so the line takes the
  // default of `webhook()` or the name that GitHub uses.
  const deliveryIdHeader =
    first === undefined
      ? (headers.get("x-delivery-id") ?? headers.get("x-github-delivery"))
      : headers.get(first.deliveryIdHeader)
  const line = (agentId: string, outcome: ReceiveOutcome["kind"] | "error") =>
    log(outcomeLine(agentId, deliveryIdHeader, outcome))

  // The raw bytes are signed, so they are checked before any parse. A delivery
  // without a valid signature gets one outcome for every name, whether an
  // agent of that name exists, has a webhook trigger or has a secret, so a
  // stranger cannot learn which names exist. The check runs against a secret
  // that nobody knows when the name has none, so the time is the same too. A
  // name that is not real never gets past this check.
  const real = first !== undefined && secret !== undefined
  const signed = verifySignature(
    real ? secret : unknownSecret,
    delivery.body,
    headers.get(first?.signatureHeader ?? defaultSignatureHeader),
  )
  if (!signed || !real) {
    line(name, "rejected")
    return {
      kind: "rejected",
      reason: "unauthorized",
      message: "The signature is missing or does not match.",
    }
  }

  // The agents of one source share the headers, as the registry checks.
  const deliveryId = validateDeliveryId(
    first,
    headers.get(first.deliveryIdHeader),
  )
  if (typeof deliveryId !== "string") {
    line(name, "rejected")
    const { kind: reason, message } = deliveryId
    return { kind: "rejected", reason, message }
  }

  let body: unknown
  try {
    body = JSON.parse(new TextDecoder().decode(delivery.body))
  } catch {
    line(name, "rejected")
    return {
      kind: "rejected",
      reason: "bad_json",
      message: "The body is not valid JSON.",
    }
  }

  const event =
    first.eventHeader === undefined ? null : headers.get(first.eventHeader)
  const outcomes: ReceiveOutcome[] = []
  // One agent that throws, such as one with a missing env variable, does not
  // keep the delivery from the others. The first error is thrown at the end,
  // so the sender tries again, and the agents that took it see a repeat.
  let failure: { error: unknown } | null = null
  for (const { agent, trigger } of targets) {
    try {
      const outcome = await agentSteps(deps, {
        agentId: agent.id,
        trigger,
        deliveryId,
        event,
        body,
        receivedAt: delivery.receivedAt,
      })
      line(agent.id, outcome.kind)
      outcomes.push(outcome)
    } catch (error) {
      line(agent.id, "error")
      failure ??= { error }
    }
  }
  if (failure !== null) throw failure.error
  return combine(outcomes)
}

/** The steps of one agent, after the checks that all agents of a route share. */
async function agentSteps(
  deps: ReceiveDeps,
  delivery: {
    agentId: string
    trigger: WebhookTrigger
    deliveryId: string
    event: string | null
    body: unknown
    receivedAt: Date
  },
): Promise<ReceiveOutcome> {
  const { agentId, trigger, deliveryId, event, body, receivedAt } = delivery
  const log = deps.log ?? warn
  const problem = checkInput(trigger, body)
  if (problem !== null) {
    const { kind: reason, message } = problem
    return { kind: "rejected", reason, message }
  }

  // Without `select`, stored as sent. The schema checked the body and did not
  // change it.
  let input = body as Json
  let groupKey: string | undefined
  let issue: number | undefined
  let repository: string | undefined
  // A label that is also a ready label of the tickets trigger waits for the
  // dispatcher, which checks the shape of the issue again (spec 5.2.1).
  if (trigger.issueLabel !== undefined) {
    const waited = await waitForShape(deps, trigger.issueLabel, {
      agentId,
      deliveryId,
      event,
      body,
      receivedAt,
    })
    if (waited !== null) return waited
  }

  // Before the claim, so an event of no interest writes nothing.
  if (trigger.select !== undefined) {
    try {
      const selected = trigger.select({
        event,
        body,
        receivedAt,
        ownerLogin: deps.ownerLogin ?? null,
      })
      if (isGroupedInput(selected)) {
        input = selected.input
        groupKey = selected.groupKey
        // Only the issue label trigger may name the issue that the pull
        // request closes, and the repository of the run (M4 6.15). A custom
        // select cannot close an issue or pick a repository.
        if (trigger.issueLabel !== undefined) {
          issue = selected.issue
          repository = selected.repository
        }
      } else {
        input = selected
      }
    } catch (error) {
      // The message of the error can quote the body, so the line takes the
      // name only.
      const name =
        error instanceof Error ? error.name : "a value that is not an Error"
      log(
        `The select of the agent ${agentId} failed on the delivery ${deliveryId}: ${name}`,
      )
      return {
        kind: "rejected",
        reason: "select_failed",
        message: "The agent could not read this event.",
      }
    }
    if (input === null) return { kind: "ignored" }
  }

  return deliver({
    db: deps.db,
    executor: deps.executor,
    agentId,
    deliveryId,
    event,
    input,
    groupKey,
    issue,
    repository,
    log,
  })
}

/**
 * True when the label is a ready label of the tickets trigger of the
 * repository (ticket loop spec 5.2.1). Then one label names a lone issue, a
 * spec and a ticket, and the shape at the time of the label can change.
 */
export function sharesTicketLabel(
  registry: Pick<Registry, "agents">,
  repository: string,
  label: string,
): boolean {
  const found = ticketAgentOf(registry, repository)
  return (
    found !== undefined &&
    readyLabels(found.label).includes(label.toLowerCase())
  )
}

/**
 * The outcome of a label event that the dispatcher takes over, or null for
 * one that goes through `select` as before. A lone issue waits (spec
 * 5.2.1). A spec goes to the watch of the automatic propose (spec 5.1.1). A
 * ticket starts nothing here.
 */
async function waitForShape(
  deps: ReceiveDeps,
  options: Readonly<IssueLabelOptions>,
  delivery: {
    agentId: string
    deliveryId: string
    event: string | null
    body: unknown
    receivedAt: Date
  },
): Promise<ReceiveOutcome | null> {
  let read: ReturnType<typeof readIssueLabelEvent>
  try {
    read = readIssueLabelEvent(options, {
      event: delivery.event,
      body: delivery.body,
      receivedAt: delivery.receivedAt,
      ownerLogin: deps.ownerLogin ?? null,
    })
  } catch {
    // `select` reads the same event and answers for it.
    return null
  }
  if (read === null) return null
  const { repository, issue } = read.input
  if (!sharesTicketLabel(deps.registry, repository, options.label)) return null
  if (read.shape === "spec") {
    await watchSpec(deps.db, repository.toLowerCase(), issue)
    return { kind: "ignored" }
  }
  if (read.shape === "ticket") return { kind: "ignored" }
  await insertLabelWait(deps.db, {
    agentId: delivery.agentId,
    deliveryId: delivery.deliveryId,
    repository,
    issueNumber: issue,
    event: delivery.event,
    input: read.input.input,
    groupKey: read.input.groupKey,
  })
  return { kind: "waiting" }
}
