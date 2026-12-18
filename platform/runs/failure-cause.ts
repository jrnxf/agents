// The typed cause of a failed or held run (docs/specs/run-failure.md): a
// layer, the raw fields, the limit records and a status class. The class
// picks the next action of the owner. No rule here reads the text of an
// error: the facts come from typed fields where the failure is made. All
// but readFailureCause is pure.

import {
  readFailedModelRequest,
  type ModelRequestRow,
} from "../db/model-requests"
import { statusOf } from "./error-status"

import type { Db } from "../db/pool"
import type { Pool } from "../define"
import type { RunFailure } from "../runtime/runner"
import type { FailureKind } from "./lifecycle"

export const failureLayers = [
  "model_api",
  "model_proxy",
  "sandbox",
  "tool",
  "github",
  "budget",
  "schema",
  "platform",
] as const
export type FailureLayer = (typeof failureLayers)[number]

export type FailureClass = "credential" | "limit" | "unreachable" | "input"

/**
 * The HTTP status of the layer, "refused" for a start that the service
 * refused, or null when no status is known.
 */
export type FailureStatus = number | "refused" | null

export type LimitName =
  | "agent_budget"
  | "agent_share"
  | "api_cap"
  | "plan_ceiling"
  | "plan_window"
  | "run_spend"
  | "run_time"
  | "sandbox_disk"
  | "run_memory"
  | "sandbox_memory"
  | "host_memory"
  | "pool_memory"
  | "free_disk"

export type LimitScope = "run" | "agent" | "pool" | "account" | "host"

export type LimitUnit = "usd" | "fraction" | "mb" | "gb" | "minutes"

/**
 * A setting that changes a limit: in the agent file, in the host env, or in
 * the body of a ticket retry (`maxUsd`, for its new run only).
 */
export type LimitSetting = {
  key: string
  /** `repository`: the run profile, `.agents/profile.jsonc`. */
  where: "agent" | "host" | "retry" | "repository"
  change: "raise" | "lower"
}

export type LimitRecord = {
  limit: LimitName
  scope: LimitScope
  /** True for the limit that holds or failed the run. Else context. */
  held: boolean
  used: number | null
  max: number | null
  unit: LimitUnit
  /** The room that this run needs, for sandbox_memory. */
  need: number | null
  /** The plan window, or the budget period ("week", "month"). */
  window: string | null
  /** An ISO time when the limit frees up by itself. */
  resetsAt: string | null
  settings: LimitSetting[]
  /** True when "Start past the limit" can pass it for this run. */
  overridable: boolean
  override: { by: string; at: string } | null
  /** For a queued hold: the other agents whose runs it holds now. */
  holds: string[]
}

/** What runs.failure_facts holds. */
export type FailureFacts = {
  status: FailureStatus
  /** The error.type of the JSON error body, or the result subtype. */
  errorType: string | null
  /** The request-id reply header of the model API. */
  upstreamRequestId: string | null
  limits: LimitRecord[]
}

export type FailureCause = FailureFacts & {
  layer: FailureLayer
  /** The request_id of the failed model_requests record. */
  requestId: string | null
}

const settingsOf: Record<LimitName, LimitSetting[]> = {
  agent_budget: [],
  agent_share: [
    { key: "AGENT_PLAN_USD_PER_WEEK", where: "host", change: "raise" },
  ],
  api_cap: [{ key: "API_CREDIT_MONTHLY_USD", where: "host", change: "raise" }],
  plan_ceiling: [{ key: "PLAN_CEILING", where: "host", change: "raise" }],
  plan_window: [],
  // The spend cap of a ticket retry raises the cap of its new run only, with
  // no deploy (retry from a workspace spec 4.4).
  run_spend: [
    { key: "maxUsd", where: "retry", change: "raise" },
    { key: "limits.maxUsd", where: "agent", change: "raise" },
  ],
  run_time: [{ key: "limits.maxMinutes", where: "agent", change: "raise" }],
  // The sandbox limits come from the run profile of the repository (run
  // profile spec 3.4).
  sandbox_disk: [
    { key: "limits.diskGb", where: "repository", change: "raise" },
  ],
  run_memory: [
    { key: "limits.memoryMb", where: "repository", change: "raise" },
  ],
  sandbox_memory: [
    { key: "limits.memoryMb", where: "repository", change: "lower" },
    { key: "SANDBOX_MEMORY_TOTAL_MB", where: "host", change: "raise" },
  ],
  // A kill for want of memory of the host, with the sandbox under its own
  // limit. A larger limit of the run does not help. The sandboxes must fit
  // in the memory that the host can give.
  host_memory: [
    { key: "SANDBOX_MEMORY_TOTAL_MB", where: "host", change: "lower" },
  ],
  // A kill at the memory pool of all sandboxes, the parent control group
  // with SANDBOX_MEMORY_TOTAL_MB as its limit, with the sandbox under its
  // own limit. A larger limit of the run does not help.
  pool_memory: [
    { key: "SANDBOX_MEMORY_TOTAL_MB", where: "host", change: "raise" },
  ],
  free_disk: [
    { key: "SANDBOX_MIN_FREE_DISK_GB", where: "host", change: "lower" },
  ],
}

const scopeOf: Record<LimitName, LimitScope> = {
  agent_budget: "agent",
  agent_share: "pool",
  api_cap: "pool",
  plan_ceiling: "account",
  plan_window: "account",
  run_spend: "run",
  run_time: "run",
  sandbox_disk: "run",
  run_memory: "run",
  sandbox_memory: "host",
  host_memory: "host",
  pool_memory: "host",
  free_disk: "host",
}

const overridableLimits = new Set<LimitName>([
  "agent_budget",
  "agent_share",
  "api_cap",
  "plan_ceiling",
])

/**
 * One limit record, with its scope and its settings from the table of the
 * spec. `pool` picks the budget key of agent_budget.
 */
export function limitRecord(
  limit: LimitName,
  fields: {
    held: boolean
    used: number | null
    max: number | null
    unit: LimitUnit
    need?: number | null
    window?: string | null
    resetsAt?: Date | string | null
    pool?: Pool
    queued?: boolean
    override?: { by: string; at: string } | null
    holds?: string[]
  },
): LimitRecord {
  const resetsAt =
    fields.resetsAt instanceof Date
      ? fields.resetsAt.toISOString()
      : (fields.resetsAt ?? null)
  return {
    limit,
    scope: scopeOf[limit],
    held: fields.held,
    used: fields.used,
    max: fields.max,
    unit: fields.unit,
    need: fields.need ?? null,
    window: fields.window ?? null,
    resetsAt,
    settings:
      limit === "agent_budget"
        ? [
            {
              key:
                fields.pool === "api"
                  ? "budget.usdPerMonth"
                  : "budget.usdPerWeek",
              where: "agent",
              change: "raise",
            },
          ]
        : settingsOf[limit],
    overridable: fields.queued === true && overridableLimits.has(limit),
    override: fields.override ?? null,
    holds: fields.holds ?? [],
  }
}

/**
 * The status class, from the limit records, the status and the layer alone
 * (spec 2.4). The class picks the next action, and where the retry goes.
 */
export function failureClass(
  cause: Pick<FailureCause, "layer" | "status" | "errorType" | "limits">,
): FailureClass {
  if (cause.limits.some((limit) => limit.held)) return "limit"
  const status = statusOf(cause)
  if (typeof status !== "number") return "input"
  if (status === 401 || status === 403) return "credential"
  // The model API sends 402 billing_error for the billing of the account
  // behind the credential. The proxy sends 402 for its own refusals.
  if (status === 402 && cause.layer === "model_api") return "credential"
  if (status === 429 || status >= 500) return "unreachable"
  return "input"
}

/**
 * True when the model API refused the credential of the pool itself
 * (credential health spec 4.1): a 401 of the model API layer. The status
 * comes from the record of the model proxy or from the result of `claude` on
 * the host, never from the result of a sandbox, so a forged 401 there does
 * not count. A refusal of the proxy has the layer model_proxy. A 403 is for
 * one model or one feature, and a 402 is not in this build.
 */
export function isCredentialRefusal(
  cause: Pick<FailureCause, "layer" | "status" | "errorType">,
): boolean {
  return cause.layer === "model_api" && statusOf(cause) === 401
}

/** The facts that a failure site knows. Each is optional. */
export type CauseFacts = {
  layer?: FailureLayer
  status?: FailureStatus
  errorType?: string | null
  limits?: LimitRecord[]
}

/** The typed facts of a runtime failure, for causeOf. */
export function runFailureFacts(failure: RunFailure): CauseFacts {
  switch (failure.kind) {
    case "result": {
      // An error result of subtype "success" names its cause in its
      // terminal reason, such as prompt_too_long. With a status, the model
      // API refused the call: a 400 for a prompt that is too long.
      const errorType = failure.terminalReason ?? failure.subtype
      return typeof failure.status === "number"
        ? { layer: "model_api", status: failure.status, errorType }
        : { errorType }
    }
    case "model_api":
      return { status: failure.status ?? null }
    case "tool":
      return failure.facts ?? {}
    case "start":
    case "init_tools":
    case "process":
      return {}
  }
}

// A record that the model API or the proxy answered with an error.
function failed(record: ModelRequestRow | null): record is ModelRequestRow {
  return (
    record !== null &&
    (record.status >= 400 ||
      record.refusal !== null ||
      record.errorType !== null)
  )
}

/**
 * The cause of a failed run (spec 3). The explicit layer of the failure site
 * comes first. Then the failed model request of the stream, when the run
 * failed on the model. Then the kind of the failure.
 */
export function causeOf(input: {
  kind: FailureKind
  facts: CauseFacts
  /** True when the run had a sandbox. */
  sandboxed: boolean
  /** The failed model request of the stream (readFailedModelRequest). */
  failedRequest: ModelRequestRow | null
}): FailureCause {
  const { kind, facts, failedRequest } = input
  const limits = facts.limits ?? []
  const own = (layer: FailureLayer, status: FailureStatus): FailureCause => ({
    layer,
    status: facts.status ?? status,
    errorType: facts.errorType ?? null,
    upstreamRequestId: null,
    requestId: null,
    limits,
  })
  if (facts.layer !== undefined) return own(facts.layer, null)
  if (
    (kind === "model_api" || kind === "result" || kind === "process") &&
    failed(failedRequest)
  ) {
    return {
      layer: failedRequest.refusal === null ? "model_api" : "model_proxy",
      status: failedRequest.status,
      errorType: failedRequest.errorType,
      upstreamRequestId: failedRequest.upstreamRequestId,
      requestId: failedRequest.requestId,
      limits,
    }
  }
  switch (kind) {
    case "model_api":
      return own("model_api", null)
    case "result":
      return own("schema", null)
    case "tool":
      return own("tool", null)
    case "start":
    case "process":
      return own(input.sandboxed ? "sandbox" : "platform", null)
    case "init_tools":
    case "platform":
      return own("platform", null)
  }
}

/** The facts of a cause, as runs.failure_facts holds them. */
export function factsOf(cause: FailureCause): FailureFacts {
  return {
    status: cause.status,
    errorType: cause.errorType,
    upstreamRequestId: cause.upstreamRequestId,
    limits: cause.limits,
  }
}

const runLimitUnits = {
  run_time: "minutes",
  sandbox_disk: "gb",
  run_memory: "mb",
  run_spend: "usd",
} as const

/**
 * The facts of a limit of the run that failed it: the time limit (a limit
 * of the service), the disk limit or the memory limit of the sandbox, or
 * the spend cap (the proxy record gives the layer of that one).
 */
export function runLimitFacts(
  limit: keyof typeof runLimitUnits,
  max: number | null,
  used: number | null,
): CauseFacts {
  const unit = runLimitUnits[limit]
  const record = limitRecord(limit, { held: true, used, max, unit })
  if (limit === "run_spend") return { limits: [record] }
  return {
    layer: limit === "run_time" ? "platform" : "sandbox",
    limits: [record],
  }
}

/**
 * The facts of a run whose `claude` the kernel killed because the host ran
 * out of memory, while the sandbox was under its own limit. The memory of
 * the sandbox is context: it shows that the limit of the run was not hit.
 */
export function hostMemoryFacts(
  memoryMb: number,
  peakMb: number | null,
): CauseFacts {
  return {
    layer: "sandbox",
    limits: [
      limitRecord("host_memory", {
        held: true,
        used: null,
        max: null,
        unit: "mb",
      }),
      limitRecord("run_memory", {
        held: false,
        used: peakMb,
        max: memoryMb,
        unit: "mb",
      }),
    ],
  }
}

/**
 * The facts of a run whose `claude` the kernel killed because the sandboxes
 * together reached their memory pool, while the sandbox was under its own
 * limit. The memory of the sandbox is context, as for a host kill.
 */
export function poolMemoryFacts(
  memoryMb: number,
  peakMb: number | null,
  poolMb: number,
): CauseFacts {
  return {
    layer: "sandbox",
    limits: [
      limitRecord("pool_memory", {
        held: true,
        used: null,
        max: poolMb,
        unit: "mb",
      }),
      limitRecord("run_memory", {
        held: false,
        used: peakMb,
        max: memoryMb,
        unit: "mb",
      }),
    ],
  }
}

/**
 * The cause of a failure, with the failed model request of the stream that
 * started at `since`. A failed read of the request gives none: the end of
 * the run must not fail on it.
 */
export async function readFailureCause(
  db: Db,
  runId: string,
  input: Omit<Parameters<typeof causeOf>[0], "failedRequest"> & {
    since: Date | null
  },
  log: (message: string) => void,
): Promise<FailureCause> {
  const { since, ...rest } = input
  let failedRequest: ModelRequestRow | null = null
  try {
    failedRequest = await readFailedModelRequest(db, runId, since)
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    log(
      `The failed model request of the run ${runId} could not be read: ${text.split("\n")[0]}`,
    )
  }
  return causeOf({ ...rest, failedRequest })
}
