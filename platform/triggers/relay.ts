// The puller (M2 spec 5.2, 8). It pulls the messages of the relay (relay/)
// from the Cloudflare queue over HTTP, gives each one to the receive steps of
// webhook.ts, and acknowledges the batch in one call. It is the only code that
// calls the queue API, and it uses `fetch` only.
//
// The queue API, read on 2026-11-30:
// https://developers.cloudflare.com/queues/configuration/pull-consumers/
// https://developers.cloudflare.com/api/resources/queues/subresources/messages/methods/pull/
// https://developers.cloudflare.com/api/resources/queues/subresources/messages/methods/ack/
//
// - A pull is short polling: it answers at once, also with no message.
// - A pulled message is leased for `visibility_timeout_ms`. A message that is
//   not acknowledged comes again after it, with one more attempt. The queue
//   deletes a message whose attempts reach `max_retries` (default 3).
// - The acknowledge call takes `acks` and `retries`, each by `lease_id`. A
//   retry can carry `delay_seconds`.
// - The guide says that a body of the `json` type comes base64-encoded, but
//   the sample responses of the guide and of the API reference show plain
//   text. The relay sends the `json` type, so the parse takes both forms.
//
// The queue token goes into the Authorization header and nowhere else: no log
// line, no error text, no notification and no state holds it.

import { deliveryClaimExpiryMs } from "../db/triggers"

import type { Notification, NotificationChannel } from "../notify/channel"
import type { ReceiveOutcome } from "./webhook"

/** What the puller gives to the receive steps for one message. */
export type RelayDelivery = {
  agentId: string
  headers: Headers
  body: Uint8Array
  receivedAt: Date
}

export type RelayOutcome = ReceiveOutcome["kind"] | "error"

/** What the Relay card reads (the Relay card decision). */
export type RelayState =
  | { status: "off" }
  | {
      status: "on"
      /** The end of the last pull that the API took, ISO 8601. */
      lastGoodPullAt: string | null
      /** The messages of the last hour, by outcome. */
      lastHour: Record<RelayOutcome, number>
      /** The last failure, with no secret and no body. */
      lastError: { at: string; text: string } | null
      /** The start of the oldest refusal of the API that goes on now. */
      refusedSince: string | null
      /** The pull alone: the one call that brings the events in. */
      pull: RelayPullState
    }

/**
 * `waiting` before the first pull ends. `failing` from the first failed pull
 * until a pull works again, with the HTTP status of the last refused pull.
 * A refused pull is any answer that is not a successful queue API envelope,
 * so a 2xx page of a proxy counts too. The status is null when no answer
 * came, or when a successful answer held no list of messages.
 */
export type RelayPullState =
  | { state: "waiting" }
  | { state: "working" }
  | { state: "failing"; since: string; httpStatus: number | null }

export const relayOff: RelayState = { status: "off" }

export type RelayPuller = {
  state(): RelayState
  /** Ends the batch in hand and stops. The rest stays in the queue. */
  stop(): Promise<void>
}

/** The time of the puller. A test passes a clock that it moves itself. */
export type RelayClock = {
  now(): number
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>
}

export const realClock: RelayClock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve()
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener("abort", done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal.addEventListener("abort", done, { once: true })
    }),
}

export const cloudflareApiBase = "https://api.cloudflare.com/client/v4"
// 10 has no data behind it (5.2). 30 s is the default of the docs.
export const batchSize = 10
export const visibilityTimeoutMs = 30_000
// A busy delivery has a claim with no run. The retry waits until that claim
// can be taken over, because each retry uses one attempt of the message. The
// 30 s on top has no data behind it: it covers a small clock difference.
export const busyRetrySeconds = deliveryClaimExpiryMs / 1000 + 30
export const firstBackoffMs = 10_000
export const maxBackoffMs = 5 * 60_000
export const refusedNoticeMs = 15 * 60_000
export const rejectedNoticeCount = 10
// The default `max_retries` of the queue. The pull does not give the setting of
// the queue.
export const defaultMaxAttempts = 3
// A bound on one call of the API, so a hung connection cannot stop the loop.
const requestTimeoutMs = 30_000
// The page of the Relay card.
const noticeUrl = "/machine"

const outcomes: readonly RelayOutcome[] = [
  "started",
  "waiting",
  "repeat",
  "ignored",
  "rejected",
  "busy",
  "error",
]

type PulledMessage = {
  id: string
  body: unknown
  leaseId: string
  /** How many times the queue gave the message, this time included. */
  attempts: number
}

type Lease = { lease_id: string; delay_seconds?: number }

/** A call that the queue API answered with a failure. */
class RefusedError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
  ) {
    super(message)
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const base64Pattern =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * The delivery in a message body, or null when the body is not a relay
 * message. A JSON text starts with `{`, and base64 never holds one, so the two
 * forms cannot be confused.
 */
export function parseRelayMessage(body: unknown): RelayDelivery | null {
  if (typeof body !== "string") return null
  let text = body.trim()
  if (!text.startsWith("{")) {
    if (!base64Pattern.test(text)) return null
    text = Buffer.from(text, "base64").toString("utf8")
  }
  let message: unknown
  try {
    message = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(message)) return null
  const { agentId, receivedAt, headers, body: bytes } = message
  if (
    typeof agentId !== "string" ||
    typeof receivedAt !== "string" ||
    !isRecord(headers) ||
    typeof bytes !== "string" ||
    !base64Pattern.test(bytes)
  ) {
    return null
  }
  const time = new Date(receivedAt)
  if (Number.isNaN(time.getTime())) return null
  const pairs: [string, string][] = []
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== "string") return null
    pairs.push([name, value])
  }
  let parsed: Headers
  try {
    // Throws on a name or a value that HTTP does not allow.
    parsed = new Headers(pairs)
  } catch {
    return null
  }
  return {
    agentId,
    headers: parsed,
    body: new Uint8Array(Buffer.from(bytes, "base64")),
    receivedAt: time,
  }
}

/** Counts by outcome, in buckets of one minute, for the last hour. */
function createHourCounter(now: () => number) {
  const minuteMs = 60_000
  const buckets = new Map<number, Record<RelayOutcome, number>>()
  const empty = () =>
    Object.fromEntries(outcomes.map((kind) => [kind, 0])) as Record<
      RelayOutcome,
      number
    >
  const prune = () => {
    const oldest = Math.floor(now() / minuteMs) - 59
    for (const minute of buckets.keys()) {
      if (minute < oldest) buckets.delete(minute)
    }
  }
  return {
    add(kind: RelayOutcome) {
      prune()
      const minute = Math.floor(now() / minuteMs)
      const bucket = buckets.get(minute) ?? empty()
      bucket[kind] += 1
      buckets.set(minute, bucket)
    },
    total(): Record<RelayOutcome, number> {
      prune()
      const sum = empty()
      for (const bucket of buckets.values()) {
        for (const kind of outcomes) sum[kind] += bucket[kind]
      }
      return sum
    },
  }
}

type Call = "pull" | "ack"

// The texts of each call. Only a refused pull points at the token: an
// acknowledge follows a pull that the API just took.
const callTexts: Record<
  Call,
  {
    failed: string
    refused: string
    refusedNotice: Omit<Notification, "url">
    worksNotice: Omit<Notification, "url">
  }
> = {
  pull: {
    failed: "The pull call failed",
    refused: "The queue API refused the pull",
    refusedNotice: {
      title: "Relay pull refused",
      body: "The queue API has refused the puller for 15 minutes. Check CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN and the queue.",
    },
    worksNotice: {
      title: "Relay pull works again",
      body: "The queue API takes the pull again. The messages that waited start their runs now.",
    },
  },
  ack: {
    failed: "The acknowledge call failed",
    refused: "The queue refused the acknowledge",
    refusedNotice: {
      title: "Relay acknowledge refused",
      body: "No acknowledge has worked for 15 minutes. A message comes again until its last attempt, and then the queue deletes it. Check the queue.",
    },
    worksNotice: {
      title: "Relay acknowledge works again",
      body: "The queue takes the acknowledge again.",
    },
  },
}

function isoOrNull(time: number | null): string | null {
  return time === null ? null : new Date(time).toISOString()
}

export function startRelayPuller(options: {
  relay: {
    accountId: string
    queueId: string
    queueToken: string
    pollSeconds: number
  }
  /** The receive steps of webhook.ts, bound to the service. */
  receive: (delivery: RelayDelivery) => Promise<ReceiveOutcome>
  /**
   * Resolves when the parts that the receive steps need are back, such as
   * the database. After an error the puller asks it before it pulls again, as
   * each pull uses one attempt of each message that it gets. When it resolves,
   * the delay between the pulls does not grow: the error was no outage.
   */
  ready?: () => Promise<unknown>
  /**
   * The attempt after which the queue deletes a message. An error on that
   * attempt sends a notification.
   */
  maxAttempts?: number
  /** The channel of V1 5.12. With none, a notice goes to the log only. */
  channel?: NotificationChannel
  log?: (line: string) => void
  /** The queue API. A test points it at a server on the test machine. */
  apiBase?: string
  clock?: RelayClock
}): RelayPuller {
  const { relay, receive, channel } = options
  const clock = options.clock ?? realClock
  const log = options.log ?? ((line: string) => console.warn(line))
  const base = `${options.apiBase ?? cloudflareApiBase}/accounts/${encodeURIComponent(
    relay.accountId,
  )}/queues/${encodeURIComponent(relay.queueId)}/messages`
  const pollMs = relay.pollSeconds * 1000
  const maxAttempts = options.maxAttempts ?? defaultMaxAttempts
  const stopping = new AbortController()
  const counts = createHourCounter(() => clock.now())

  let lastGoodPullAt: number | null = null
  let lastError: { at: number; text: string } | null = null
  // The refusal of each call that goes on now. It ends only when that call
  // works again: a good pull says nothing about the acknowledge.
  const refusals: Record<Call, { since: number; noticed: boolean } | null> = {
    pull: null,
    ack: null,
  }
  // The pull alone, for the Relay card: a failed pull since `since`.
  let pullFailure: { since: number; httpStatus: number | null } | null = null
  let rejectedInARow = 0
  let rejectedNoticeSent = false
  // The messages that already had the notice of their last attempt.
  const notHandled = new Set<string>()

  // A text from outside can hold anything: keep it short, and never the token.
  const clean = (text: string) =>
    text.replaceAll(relay.queueToken, "[token]").slice(0, 300)

  const fail = (text: string) => {
    lastError = { at: clock.now(), text: clean(text) }
    log(`Relay: ${lastError.text}`)
  }

  const notify = (note: Omit<Notification, "url">) => {
    log(`Relay notice: ${note.title}. ${note.body}`)
    if (channel === undefined) return
    void Promise.resolve()
      .then(() => channel.send({ ...note, url: noticeUrl }))
      .catch((error: unknown) => {
        log(
          `The ${channel.name} notification failed: ${clean(errorText(error))}`,
        )
      })
  }

  async function call(
    action: Call,
    payload: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    let response: Response
    try {
      response = await fetch(`${base}/${action}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${relay.queueToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(requestTimeoutMs),
        ]),
      })
    } catch (error) {
      throw new Error(`${callTexts[action].failed}: ${errorText(error)}`, {
        cause: error,
      })
    }
    const data: unknown = await response.json().catch(() => null)
    if (!response.ok || !isRecord(data) || data.success !== true) {
      const first =
        isRecord(data) && Array.isArray(data.errors) ? data.errors[0] : null
      const detail = isRecord(first)
        ? ` (code ${String(first.code)}: ${String(first.message)})`
        : ""
      throw new RefusedError(
        `${callTexts[action].refused}: HTTP ${response.status}${detail}.`,
        response.status,
      )
    }
    return data.result
  }

  async function pull(): Promise<PulledMessage[]> {
    const result = await call(
      "pull",
      { batch_size: batchSize, visibility_timeout_ms: visibilityTimeoutMs },
      stopping.signal,
    )
    const list =
      isRecord(result) && Array.isArray(result.messages)
        ? result.messages
        : null
    if (list === null) {
      throw new Error("The pull gave no list of messages.")
    }
    const messages: PulledMessage[] = []
    for (const item of list) {
      // A message with no lease cannot be acknowledged. It comes again after
      // its lease, as any message that is not acknowledged.
      if (!isRecord(item) || typeof item.lease_id !== "string") continue
      messages.push({
        id: typeof item.id === "string" ? item.id : "?",
        body: item.body,
        leaseId: item.lease_id,
        attempts: typeof item.attempts === "number" ? item.attempts : 0,
      })
    }
    return messages
  }

  function countRejected(rejected: boolean, reason: string) {
    if (rejected) {
      rejectedInARow += 1
      if (rejectedInARow >= rejectedNoticeCount && !rejectedNoticeSent) {
        rejectedNoticeSent = true
        notify({
          title: "Relay messages rejected",
          body: `The service rejected ${rejectedInARow} relay messages in a row (the last reason: ${reason}). Check that the webhook secret (WEBHOOK_SECRET_<SOURCE> for an agent with a source, else WEBHOOK_SECRET_<AGENT_ID>) is the same on the host and at the relay.`,
        })
      }
      return
    }
    rejectedInARow = 0
    if (rejectedNoticeSent) {
      rejectedNoticeSent = false
      notify({
        title: "Relay messages taken again",
        body: "The service takes the relay messages again.",
      })
    }
  }

  /** One notice when a message that was not handled had its last attempt. */
  function lastAttemptFailed(message: PulledMessage, agentId: string) {
    if (message.attempts < maxAttempts || notHandled.has(message.id)) return
    notHandled.add(message.id)
    // The ids only: the text of an error can quote the body.
    notify({
      title: "Relay message not handled",
      body: `The service could not handle the message ${message.id} of the agent ${clean(agentId)} on its last attempt. The queue can delete it now.`,
    })
  }

  /** Handles one message. Returns its lease action, or null for no action. */
  async function handle(message: PulledMessage): Promise<Lease | null> {
    const delivery = parseRelayMessage(message.body)
    let outcome: ReceiveOutcome
    if (delivery === null) {
      outcome = { kind: "rejected", reason: "bad_json", message: "" }
    } else {
      try {
        outcome = await receive(delivery)
      } catch (error) {
        // The database is down, the service stops, or this message cannot be
        // handled. It comes again after its lease.
        counts.add("error")
        fail(
          `The message ${message.id} could not be handled: ${errorText(error)}`,
        )
        lastAttemptFailed(message, delivery.agentId)
        return null
      }
    }
    counts.add(outcome.kind)
    switch (outcome.kind) {
      case "busy":
        // A claim that a failed attempt left holds the delivery. On the last
        // attempt the retry never comes.
        if (delivery !== null) lastAttemptFailed(message, delivery.agentId)
        return { lease_id: message.leaseId, delay_seconds: busyRetrySeconds }
      case "rejected": {
        // The reason only: the message of an outcome can quote the body.
        const reason = delivery === null ? "bad_message" : outcome.reason
        log(`Relay: the message ${message.id} was rejected: ${reason}.`)
        countRejected(true, reason)
        return { lease_id: message.leaseId }
      }
      default:
        countRejected(false, outcome.kind)
        return { lease_id: message.leaseId }
    }
  }

  function callRefused(action: Call, error: unknown) {
    const message = errorText(error)
    fail(message)
    const refusal = (refusals[action] ??= {
      since: clock.now(),
      noticed: false,
    })
    if (!refusal.noticed && clock.now() - refusal.since >= refusedNoticeMs) {
      refusal.noticed = true
      const { title, body } = callTexts[action].refusedNotice
      notify({ title, body: `${body} ${clean(message)}` })
    }
  }

  function callWorks(action: Call) {
    if (refusals[action]?.noticed) notify(callTexts[action].worksNotice)
    refusals[action] = null
  }

  async function loop() {
    let delayMs = 0
    let backoffMs = 0
    // True after an error of the receive steps: ask `ready` before a pull.
    let probe = false
    const backOff = () => {
      backoffMs =
        backoffMs === 0 ? firstBackoffMs : Math.min(backoffMs * 2, maxBackoffMs)
      delayMs = backoffMs
    }
    while (!stopping.signal.aborted) {
      if (delayMs > 0) await clock.sleep(delayMs, stopping.signal)
      if (stopping.signal.aborted) break
      if (probe && options.ready !== undefined) {
        try {
          await options.ready()
        } catch (error) {
          fail(`The service is not ready for the queue: ${errorText(error)}`)
          backOff()
          continue
        }
        // The service is ready, so one bad message must not hold back the
        // others: the next error starts at the first delay again. A refused
        // acknowledge keeps its delay.
        if (refusals.ack === null) backoffMs = 0
      }
      probe = false

      let batch: PulledMessage[]
      try {
        batch = await pull()
      } catch (error) {
        if (stopping.signal.aborted) break
        pullFailure = {
          since: pullFailure?.since ?? clock.now(),
          httpStatus: error instanceof RefusedError ? error.httpStatus : null,
        }
        callRefused("pull", error)
        backOff()
        continue
      }
      lastGoodPullAt = clock.now()
      pullFailure = null
      callWorks("pull")

      // Each message of the batch is handled, also when a stop comes: the
      // batch ends, and the rest stays in the queue.
      const acks: Lease[] = []
      const retries: Lease[] = []
      for (const message of batch) {
        const lease = await handle(message)
        if (lease === null) probe = true
        else if (lease.delay_seconds === undefined) acks.push(lease)
        else retries.push(lease)
      }

      if (acks.length > 0 || retries.length > 0) {
        try {
          await call("ack", { acks, retries }, new AbortController().signal)
          callWorks("ack")
        } catch (error) {
          // The messages come again after their lease. A started run then
          // gets the outcome `repeat`.
          callRefused("ack", error)
          backOff()
          continue
        }
      }

      if (probe) {
        backOff()
        continue
      }
      backoffMs = 0
      delayMs = batch.length >= batchSize ? 0 : pollMs
    }
  }

  const running = loop().catch((error: unknown) => {
    // Not expected: each step above catches its own failure.
    fail(`The puller stopped: ${errorText(error)}`)
  })

  return {
    state() {
      const refused = Object.values(refusals).flatMap((refusal) =>
        refusal === null ? [] : [refusal.since],
      )
      return {
        status: "on",
        lastGoodPullAt: isoOrNull(lastGoodPullAt),
        lastHour: counts.total(),
        lastError:
          lastError === null
            ? null
            : {
                at: new Date(lastError.at).toISOString(),
                text: lastError.text,
              },
        refusedSince: isoOrNull(
          refused.length === 0 ? null : Math.min(...refused),
        ),
        pull:
          pullFailure !== null
            ? {
                state: "failing",
                since: new Date(pullFailure.since).toISOString(),
                httpStatus: pullFailure.httpStatus,
              }
            : lastGoodPullAt === null
              ? { state: "waiting" }
              : { state: "working" },
      }
    },
    async stop() {
      stopping.abort()
      await running
    },
  }
}
