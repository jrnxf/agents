// What the run page says about the typed cause of a failed or held run
// (docs/specs/run-failure.md). The layer, the status class and the limit
// records write all the words and pick the actions. No rule here reads the
// text of an error: the page shows the raw text as it is.

import { formatDuration, modelName } from "@jrnxf/agents/chat/client"
import { statusOf } from "@platform/runs/error-status"

import type {
  ApiFailedRequest,
  ApiFailureCause,
  ApiFailureLayer,
  ApiLimitRecord,
} from "@platform/http/api-types"

export type CauseInput = {
  cause: ApiFailureCause
  /** The failed step, or null when the run failed before step 1. */
  step: number | null
  /** True when a retry from the failed step can copy the workspace. */
  stepCopyOk: boolean
  /** The pool of the run, when the failed request does not name one. */
  pool: "plan" | "api"
  agentId: string
  /** The failed model request, with its raw error. */
  request: ApiFailedRequest | null
  /** When the run ended, for the time of a failure with no request. */
  endedAt: string | null
  /** True for a queued run that the cause holds. */
  queued: boolean
  now: number
}

export type LimitMeter = {
  limit: ApiLimitRecord["limit"]
  label: string
  /** Who the limit covers: "this run", "the plan pool". */
  scope: string
  /** "94%", "$2.03 of $2.00". */
  text: string
  /** 0 to 1, for the bar. */
  value: number
  /** Where the limit sits on the bar, for a fraction with a ceiling. */
  mark: number | null
  held: boolean
  /** The reset, the settings, or "Fine". */
  sub: string
  /** "You started this run past the limit at Sat 20:31". */
  override: string | null
}

export type CauseRetry = {
  from: "step" | "start"
  label: string
  /** True for the class where a retry can pass now: it comes first. */
  first: boolean
}

export type CauseView = {
  class: ApiFailureCause["class"]
  /** The short name of the layer, for the chip of the fix card. */
  layerLabel: string
  /** The name of the failed call, for its row in the timeline. */
  callName: string
  /** What the failed call was: the path and model of a model request. */
  callTarget: string | null
  /** The status of the call, for the pill of its row. */
  statusLabel: string | null
  title: string
  say: string
  /** The steps of the fix. A `code` span is a key or a command. */
  fix: string[]
  /** The facts of the failed call, as label and value. */
  facts: [string, string][]
  meters: LimitMeter[]
  /** True when "Start past the limit" can pass the held limit. */
  override: boolean
  /** The retry of a failed run. Null for a queued run. */
  retry: CauseRetry | null
  /** One line at the foot of the fix card. */
  note: string
}

const LAYERS: Record<
  ApiFailureLayer,
  {
    name: string
    label: string
    desc: string
    rejects: string
    fromStep: boolean
  }
> = {
  model_api: {
    name: "the model API",
    label: "Model API",
    desc: "The model API, through the model proxy",
    rejects: "the request",
    fromStep: true,
  },
  model_proxy: {
    name: "the model proxy",
    label: "Model proxy",
    desc: "The model proxy of the host. The model API did not get the request",
    rejects: "the request",
    fromStep: true,
  },
  sandbox: {
    name: "the sandbox",
    label: "Sandbox",
    desc: "The sandbox of the run, on the host",
    rejects: "the start",
    fromStep: false,
  },
  tool: {
    name: "the tool",
    label: "Tool",
    desc: "A tool of the agent",
    rejects: "the call",
    fromStep: true,
  },
  github: {
    name: "GitHub",
    label: "GitHub",
    desc: "GitHub, called by a tool",
    rejects: "the call",
    fromStep: true,
  },
  budget: {
    name: "the budget",
    label: "Budget",
    desc: "The budget checks of the service, before the start",
    rejects: "the start",
    fromStep: false,
  },
  schema: {
    name: "the result check",
    label: "Result",
    desc: "The result check of claude, against the result schema",
    rejects: "the result",
    fromStep: false,
  },
  platform: {
    name: "the service",
    label: "Service",
    desc: "The service itself",
    rejects: "the run",
    fromStep: false,
  },
}

const CLASS_NAMES: Record<ApiFailureCause["class"], string> = {
  credential: "Credential",
  limit: "Limit",
  unreachable: "Out of reach or busy",
  input: "Input",
}

// What a status means, in one sentence.
const STATUS: Record<string, string> = {
  400: "The request is not valid.",
  401: "The credential is not valid.",
  402: "The billing of the account refused it.",
  403: "The credential has no access.",
  404: "The target does not exist, or the credential cannot see it.",
  409: "The target is in a state that does not allow it.",
  413: "The request is too large.",
  422: "The input is not valid.",
  429: "Too many requests.",
  500: "The server failed.",
  502: "The upstream could not be reached.",
  503: "The server is busy.",
  504: "The upstream did not answer in time.",
  529: "The server is busy.",
  refused: "The service refused the start.",
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]
const pad = (n: number) => String(n).padStart(2, "0")
const DAY_MS = 86_400_000

/**
 * A time near `now`, in the zone of the browser: "23:00" on the same day,
 * "Thu 14:00" within 6 days, else "1 Jan".
 */
export function nearTime(iso: string, now: number): string {
  const date = new Date(iso)
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const today = new Date(now)
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  if (sameDay) return time
  const days = Math.abs(date.getTime() - now) / DAY_MS
  if (days < 6) return `${WEEKDAYS[date.getDay()]} ${time}`
  return `${date.getDate()} ${MONTHS[date.getMonth()]}`
}

/** "in 2h 16m", "in 4d 17h", "in 12m". Null for a time that passed. */
function inTime(iso: string, now: number): string | null {
  const minutes = Math.round((Date.parse(iso) - now) / 60_000)
  if (minutes <= 0) return null
  return `in ${formatDuration(minutes * 60)}`
}

function amount(value: number, unit: ApiLimitRecord["unit"]): string {
  switch (unit) {
    case "usd":
      return `$${value.toFixed(2)}`
    case "fraction":
      return `${Math.round(value * 100)}%`
    case "mb":
      return `${Math.round(value)} MB`
    case "gb":
      return `${Number(value.toFixed(1))} GB`
    case "minutes":
      return `${Math.round(value)}m`
  }
}

function windowWords(window: string | null): string | null {
  switch (window) {
    case null:
      return null
    case "five_hour":
      return "5-hour window"
    case "seven_day":
      return "7-day window"
    case "week":
      return "this week"
    case "month":
      return "this month"
    default:
      return window
  }
}

/** The name of a limit in a sentence: "the budget of coding-agent". */
function limitName(record: ApiLimitRecord, agentId: string): string {
  switch (record.limit) {
    case "agent_budget":
      return `the budget of ${agentId}`
    case "agent_share":
      return "the plan share of all agents"
    case "api_cap":
      return "the API credits of all agents"
    case "plan_ceiling":
      return "the Claude account"
    case "plan_window":
      return `the ${windowWords(record.window) ?? "window"} of the plan`
    case "run_spend":
      return "the spend of this run"
    case "run_time":
      return "the time of this run"
    case "sandbox_disk":
      return "the disk of this sandbox"
    case "run_memory":
      return "the memory of this sandbox"
    case "sandbox_memory":
      return "the sandbox memory of the host"
    case "host_memory":
      return "the memory of the host"
    case "pool_memory":
      return "the memory pool of the sandboxes"
    case "free_disk":
      return "the free disk of the host"
  }
}

const LIMIT_LABELS: Record<ApiLimitRecord["limit"], string> = {
  agent_budget: "Agent budget",
  agent_share: "Agents share of the plan",
  api_cap: "API credits",
  plan_ceiling: "Claude account",
  plan_window: "Plan",
  run_spend: "Run spend",
  run_time: "Run time",
  sandbox_disk: "Sandbox disk",
  run_memory: "Run memory",
  sandbox_memory: "Sandbox memory",
  host_memory: "Host memory",
  pool_memory: "Sandbox pool",
  free_disk: "Free disk",
}

// What a wider scope means for the owner.
const SCOPE_NOTE: Partial<Record<ApiLimitRecord["scope"], string>> = {
  account: "Your own sessions use the same account.",
  pool: "All agents of the pool share it.",
}

function scopeWords(record: ApiLimitRecord): string {
  switch (record.scope) {
    case "run":
      return "this run"
    case "agent":
      return "this agent"
    case "account":
      return "the plan account"
    case "pool":
      return record.limit === "api_cap" ? "the API pool" : "the plan pool"
    case "host":
      return "the host"
  }
}

// "Raise `key` in the agent file.", or "Or raise ..." after another way.
// The setting of a retry is the spend cap of a ticket retry, for its run only.
function settingWords(
  setting: ApiLimitRecord["settings"][number],
  or = false,
): string {
  const change = or ? `Or ${setting.change}` : cap(setting.change)
  if (setting.where === "retry") {
    return `${change} the spend cap of a ticket retry, for that run only.`
  }
  const where =
    setting.where === "agent"
      ? "the agent file"
      : setting.where === "repository"
        ? "the run profile of the repository (`.agents/profile.jsonc`)"
        : "the env of the host"
  return `${change} \`${setting.key}\` in ${where}.`
}

/** "94%", "$2.03 of $2.00", "8192 MB need, 6144 MB in all". */
function usage(record: ApiLimitRecord): string | null {
  const { used, max, unit } = record
  if (
    record.limit === "sandbox_memory" &&
    record.need !== null &&
    max !== null
  ) {
    return used === null
      ? `needs ${amount(record.need, unit)} of ${amount(max, unit)}`
      : `needs ${amount(record.need, unit)}, ${amount(used, unit)} of ${amount(max, unit)} in use`
  }
  if (record.limit === "free_disk" && used !== null && max !== null) {
    return `${amount(used, unit)} free, needs ${amount(max, unit)}`
  }
  if (used === null) return null
  if (unit === "fraction") return amount(used, unit)
  return max === null
    ? amount(used, unit)
    : `${amount(used, unit)} of ${amount(max, unit)}`
}

function meterOf(record: ApiLimitRecord, now: number): LimitMeter {
  const { used, max, unit } = record
  let value = 0
  if (record.limit === "sandbox_memory" && record.need !== null && max) {
    value = ((used ?? 0) + record.need) / max
  } else if (unit === "fraction") {
    value = used ?? 0
  } else if (used !== null && max) {
    value = used / max
  }
  const window = windowWords(record.window)
  const label = window
    ? `${LIMIT_LABELS[record.limit]} · ${window}`
    : LIMIT_LABELS[record.limit]
  const sub = record.held
    ? [
        unit === "fraction" && max !== null
          ? `Limit ${amount(max, unit)}`
          : null,
        record.resetsAt === null
          ? "No reset"
          : `Resets ${nearTime(record.resetsAt, now)}${inTime(record.resetsAt, now) ? `, ${inTime(record.resetsAt, now)}` : ""}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "Fine"
  return {
    limit: record.limit,
    label,
    scope: scopeWords(record),
    text: usage(record) ?? "–",
    value: Math.max(0, Math.min(1, value)),
    mark: unit === "fraction" && max !== null && max < 1 ? max : null,
    held: record.held,
    sub,
    override:
      record.override === null
        ? null
        : `You started this run past the limit at ${nearTime(record.override.at, now)}.`,
  }
}

/** The credential that a layer uses, by the pool of the run. */
function credentialOf(
  layer: ApiFailureLayer,
  pool: "plan" | "api",
): { name: string; key: string; where: string } | null {
  if (layer === "model_api") {
    return pool === "plan"
      ? {
          name: "plan token",
          key: "CLAUDE_CODE_OAUTH_TOKEN",
          where: "the env of the host",
        }
      : {
          name: "API key",
          key: "ANTHROPIC_API_KEY",
          where: "the env of the host",
        }
  }
  if (layer === "github") {
    return {
      name: "GitHub App",
      key: "",
      where: "the GitHub settings of the account",
    }
  }
  return null
}

function callOf(
  cause: ApiFailureCause,
  request: ApiFailedRequest | null,
  queued: boolean,
  step: number | null,
): { name: string; target: string | null } {
  switch (cause.layer) {
    case "model_api":
    case "model_proxy":
      if (request === null) return { name: "Model request", target: null }
      return {
        name: "Model request",
        target:
          request.refusal !== null
            ? `refused by the proxy: ${request.refusal}`
            : [
                `POST ${request.path}`,
                request.model && modelName(request.model),
              ]
                .filter(Boolean)
                .join(" · "),
      }
    case "sandbox":
      // A failure at a step is the disk or the process, not the start.
      return { name: step === null ? "Sandbox start" : "Sandbox", target: null }
    case "budget":
      return {
        name: queued ? "Queued" : "Budget check",
        target: "budget checks",
      }
    case "schema":
      return { name: "Result check", target: cause.errorType }
    case "tool":
      return { name: "Tool call", target: null }
    case "github":
      return { name: "GitHub call", target: null }
    case "platform":
      return { name: "Service", target: null }
  }
}

/**
 * The words and the actions of a typed cause. The class picks the title,
 * the next action and the order of the buttons: the retry comes last, as
 * an outline button "after the fix", except for a cause that a retry can
 * pass now.
 */
export function causeView(input: CauseInput): CauseView {
  const { cause, step, request, queued, now, agentId } = input
  const layer = LAYERS[cause.layer]
  const pool = request?.pool ?? input.pool
  const cred = credentialOf(cause.layer, pool)
  const held = cause.limits.find((l) => l.held) ?? null
  const fromStep =
    !queued && layer.fromStep && step !== null && step > 1 && input.stepCopyOk
  const from = fromStep ? `step ${step}` : "the start"
  const kept = fromStep ? ` Steps 1 to ${step - 1} are kept.` : ""
  const call = callOf(cause, request, queued, step)
  const status = statusOf(cause)
  // An error event in a stream of status 200 names its error type.
  const shownStatus =
    status !== cause.status && cause.errorType !== null
      ? cause.errorType
      : status === null
        ? null
        : String(status)
  const statusText = status === null ? "" : (STATUS[String(status)] ?? "")
  const got = typeof cause.status === "number" ? `got ${shownStatus}` : "failed"
  const at = step === null ? "before step 1" : `at step ${step}`
  const subject = call.target ? `${call.name} (${call.target})` : call.name

  let title: string
  let say: string
  let fix: string[]
  let retryLabel = `Retry from ${from}`
  let note: string

  switch (cause.class) {
    case "credential": {
      title = cred
        ? `${cap(layer.name)} refused the ${cred.name}`
        : `${cap(layer.name)} refused the credential`
      say = `${subject} ${got} ${at}. ${statusText} Each run that uses this credential fails the same way until you fix it.`
      fix =
        cred === null
          ? ["Fix the credential of the call."]
          : cred.key === ""
            ? [
                `Check the ${cred.name} in ${cred.where}: it must reach the repository of the call.`,
              ]
            : [
                `Fix or replace the ${cred.name} (\`${cred.key}\`) in ${cred.where}.`,
                "Restart the service.",
              ]
      fix.push(`Retry from ${from}.`)
      retryLabel = "Retry after the fix"
      note = `A retry now uses the same ${cred?.name ?? "credential"} and fails again.`
      break
    }
    case "limit": {
      const record = held ?? cause.limits[0]
      const name = record ? limitName(record, agentId) : "a limit"
      const agentFine = cause.limits.filter(
        (l) => !l.held && l.scope === "agent",
      )
      const wide = record?.scope === "account" || record?.scope === "pool"
      title = `${cap(name)} is at its limit${wide && agentFine.length > 0 ? ", not this agent" : ""}`
      const use = record ? usage(record) : null
      const reset = record?.resetsAt ? nearTime(record.resetsAt, now) : null
      const hostKill = record?.limit === "host_memory"
      const poolKill = record?.limit === "pool_memory"
      const sandboxUse =
        hostKill || poolKill
          ? cause.limits.find((l) => l.limit === "run_memory")
          : undefined
      // The peak covers the whole life of the container, so the text names
      // only the limit.
      const sandboxMax = sandboxUse?.max ?? null
      const sandboxLimit =
        sandboxUse && sandboxMax !== null
          ? amount(sandboxMax, sandboxUse.unit)
          : null
      const parts = [
        // The raw error of these limits says only "exited with code 137".
        record?.limit === "run_memory"
          ? `The kernel killed claude ${at}, because the sandbox was at its memory limit.`
          : "",
        hostKill || poolKill
          ? `The kernel killed claude ${at}, because ${poolKill ? `the sandboxes together reached their memory pool${record.max === null ? "" : ` of ${amount(record.max, record.unit)}`}` : "the host ran out of memory"}. The sandbox did not reach its own limit${sandboxLimit === null ? "" : ` of ${sandboxLimit}`} at that kill, so a larger limit of the run does not help.`
          : use === null
            ? `${cap(name)} is at its limit.`
            : `${cap(name)}: ${use}.`,
        hostKill || poolKill
          ? ""
          : reset === null
            ? "It does not reset by itself."
            : `It resets ${reset}${inTime(record?.resetsAt ?? "", now) ? `, ${inTime(record?.resetsAt ?? "", now)}` : ""}.`,
        record ? (SCOPE_NOTE[record.scope] ?? "") : "",
        ...agentFine.map((l) => {
          const fine = usage(l)
          return `${cap(limitName(l, agentId))} is fine${fine ? `: ${fine}` : ""}.`
        }),
      ]
      say = parts.filter(Boolean).join(" ") + kept
      fix = []
      if (reset !== null) {
        fix.push(
          queued
            ? `Nothing, if it can wait. The run starts by itself at the reset, ${reset}.`
            : `Wait for the reset, ${reset}. Then retry from ${from}.`,
        )
      }
      const canPass =
        queued && record?.overridable === true && record.override === null
      if (canPass) fix.push("Start past the limit, for this run only.")
      if (hostKill) {
        fix.push("Free memory on the host, or give the host more memory.")
      }
      if (poolKill) fix.push("Wait until fewer runs are live.")
      for (const s of record?.settings ?? []) {
        fix.push(settingWords(s, hostKill || poolKill))
      }
      if (poolKill) fix.push("The host must have that memory free.")
      if (!queued && (record?.settings.length ?? 0) > 0) {
        fix.push(`Then retry from ${from}.`)
      }
      if (record?.limit === "run_memory") {
        fix.push(
          "Or tell the agent to run its heavy commands one at a time, so the run needs less memory.",
        )
      }
      retryLabel =
        reset === null ? "Retry after the fix" : "Retry after the reset"
      note = queued
        ? reset === null
          ? "The run waits until the limit frees up."
          : `No action is needed. The run starts at the reset, ${reset}.`
        : hostKill
          ? "While the host is short of memory, a retry fails the same way."
          : poolKill
            ? "While the other runs hold the pool, a retry can fail the same way."
            : reset === null
              ? "With the same settings, a retry fails the same way."
              : `Before the reset, ${reset}, a retry fails the same way.`
      break
    }
    case "unreachable": {
      title = `${cap(layer.name)} is out of reach or busy`
      say = `${subject} ${got} ${at}. ${statusText} This is often brief.${kept}`
      fix = [
        `Retry from ${from}.`,
        `If it fails again, check the status of ${layer.name}.`,
      ]
      note = "A retry can pass. Nothing needs a change first."
      break
    }
    case "input": {
      title =
        cause.layer === "schema"
          ? "The agent gave no valid result"
          : cause.layer === "platform"
            ? "The service failed the run"
            : cause.layer === "sandbox" && step !== null
              ? // A failure at a step is the process, not the start.
                "The claude process failed in the sandbox"
              : `${cap(layer.name)} rejected ${layer.rejects}`
      say = `${subject} ${got} ${at}.${statusText ? ` ${statusText}` : ""}${kept}`
      fix = [
        "Read the raw error and the last message of the agent.",
        "Fix the input: the task, the agent file or its store.",
        `Retry from ${from}.`,
      ]
      retryLabel = "Retry after the fix"
      note = "The same input fails the same way. Retry after the fix."
      break
    }
  }

  const facts: [string, string][] = [
    ["Layer", layer.desc],
    ["Class", CLASS_NAMES[cause.class]],
  ]
  if (cause.status !== null || cause.errorType !== null) {
    facts.push([
      "Status",
      [cause.status, cause.errorType].filter((v) => v !== null).join(" · "),
    ])
  }
  if (cred !== null && cred.key !== "") {
    facts.push(["Credential", `${cap(cred.name)} · ${cred.key} · ${pool} pool`])
  }
  if (step !== null) facts.push(["Step", String(step)])
  const time = request?.at ?? input.endedAt
  if (time !== null) facts.push(["Time", nearTime(time, now)])
  if (cause.requestId !== null) facts.push(["Request id", cause.requestId])
  if (cause.upstreamRequestId !== null) {
    facts.push(["Upstream request id", cause.upstreamRequestId])
  }
  const others = held?.holds ?? []
  if (others.length > 0) facts.push(["Also held", others.join(", ")])

  // The service reads no use of the memory of the host or of the pool at a
  // kill, so neither has a meter. The meter of the run memory shows the peak.
  const meters = [...cause.limits]
    .filter(
      (record) =>
        record.limit !== "host_memory" && record.limit !== "pool_memory",
    )
    .toSorted((a, b) => Number(b.held) - Number(a.held))
    .map((record) => meterOf(record, now))

  return {
    class: cause.class,
    layerLabel: layer.label,
    callName: call.name,
    callTarget: call.target,
    statusLabel: shownStatus,
    title,
    say: say.replace(/\s+/g, " ").trim(),
    fix,
    facts,
    meters,
    override: queued && held?.overridable === true && held.override === null,
    retry: queued
      ? null
      : {
          from: fromStep ? "step" : "start",
          label: retryLabel,
          first: cause.class === "unreachable",
        },
    note,
  }
}
