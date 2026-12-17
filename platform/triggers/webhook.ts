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
import { scheduleSpecPropose, watchSpec } from "../db/ticket-watches"
import { isOpenTicket } from "../db/tickets"
import { claimDelivery, releaseDelivery, setDeliveryRun } from "../db/triggers"
import {
  isGroupedInput,
  readIssueLabelEvent,
  type IssueLabelOptions,
} from "../define/triggers"
import { ticketAgentOf, webhookAgents, type Registry } from "../registry"
import { readyLabels } from "../tickets/ready"
import {
  proposeDelayMs,
  receiveSubIssues,
  type SubIssueDeps,
} from "../tickets/sub-issues"
import { detectCiRed, dryRunPrefix } from "./ci-red"

import type { Json } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { Agent, RunSubject, WebhookTrigger } from "../define"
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
  /** What the run is about, from the select of the agent. */
  subject?: RunSubject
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
      ...(deps.subject === undefined ? {} : { subject: deps.subject }),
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

export type ReceiveDeps = {
  registry: Pick<Registry, "agents">
  db: Db
  executor: Pick<Executor, "submit">
  webhookSecrets: Readonly<Record<string, string>>
  /** `GITHUB_OWNER_LOGIN`, for the `select` of a trigger that needs it. */
  ownerLogin?: string
  /**
   * The ticket loop: a sub_issues event or the label of a spec schedules its
   * propose (ticket loop spec 5.1.1). With none, the dispatcher is off.
   */
  tickets?: Pick<SubIssueDeps, "canceller" | "delayMs">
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
  busy: 4,
  started: 3,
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
  // The ticket loop reads the sub-issue changes of the GitHub App. No agent
  // trigger owns them, so this step runs once for the source.
  if (
    event === "sub_issues" &&
    first.source === "github" &&
    deps.tickets !== undefined
  ) {
    try {
      const result = await receiveSubIssues(
        { ...deps.tickets, db: deps.db, registry: deps.registry, log },
        body,
      )
      log(
        result.kind === "scheduled"
          ? `Delivery: tickets, id ${shownId(deliveryId)}, propose of ${result.repository}#${result.specIssue} scheduled.`
          : `Delivery: tickets, id ${shownId(deliveryId)}, outcome ignored.`,
      )
    } catch (error) {
      log(`Delivery: tickets, id ${shownId(deliveryId)}, outcome error.`)
      failure ??= { error }
    }
  }
  // The dry run of the CI fix run: a red suite on the head of a chat pull
  // request writes one line. It starts nothing, so its fault only logs.
  if (event === "check_suite" && first.source === "github") {
    try {
      await detectCiRed({ db: deps.db, log }, shownId(deliveryId), body)
    } catch (error) {
      log(
        `${dryRunPrefix} the delivery ${shownId(deliveryId)} could not be matched: ${errorText(error)}`,
      )
    }
  }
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
  let subject: RunSubject | undefined
  // The label of a spec starts no run here: it schedules the propose of the
  // spec (spec 5.1.1, 5.2.1). `select` below then ignores the event.
  if (trigger.issueLabel !== undefined) {
    await proposeLabeledSpec(deps, trigger.issueLabel, {
      event,
      body,
      receivedAt,
    })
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
        subject = selected.subject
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

  // A ticket of an open list belongs to the ticket loop, whatever the shape
  // of the issue, so its label starts no second run (ticket loop spec 5.2.1).
  if (
    issue !== undefined &&
    repository !== undefined &&
    (await isOpenTicket(deps.db, repository, issue))
  ) {
    log(
      `The label on ${repository}#${issue} starts no run of the agent ${agentId}: the issue is a ticket of an open ticket list, so the ticket loop runs it.`,
    )
    return { kind: "ignored" }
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
    subject,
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
 * The owner's label on an open spec, when the label is also the ready label
 * of the ticket agent of the repository: the propose of the spec comes after
 * the debounce. A lone issue starts its run at once through `select`, and a
 * later sub-issue cancels that run (platform/tickets/sub-issues.ts).
 */
async function proposeLabeledSpec(
  deps: ReceiveDeps,
  options: Readonly<IssueLabelOptions>,
  delivery: { event: string | null; body: unknown; receivedAt: Date },
): Promise<void> {
  if (deps.tickets === undefined) return
  let read: ReturnType<typeof readIssueLabelEvent>
  try {
    read = readIssueLabelEvent(options, {
      ...delivery,
      ownerLogin: deps.ownerLogin ?? null,
    })
  } catch {
    // `select` reads the same event and answers for it.
    return
  }
  if (read === null || read.shape !== "spec") return
  const { repository, issue } = read.input
  if (!sharesTicketLabel(deps.registry, repository, options.label)) return
  const key = repository.toLowerCase()
  await watchSpec(deps.db, key, issue)
  await scheduleSpecPropose(
    deps.db,
    { repository: key, specIssue: issue },
    deps.tickets.delayMs ?? proposeDelayMs,
  )
}
