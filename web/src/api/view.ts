// Adapters from the API shapes to the shapes the screens draw. They keep the
// look of the settled UI while the data comes from the service.

import { formatDuration } from "@jrnxf/tiller/chat/client"

import type {
  ApiAgent,
  ApiAgentEntry,
  ApiRun,
  ApiRunHandoff,
  ApiRunState,
} from "@platform/http/api-types"

/** The state of a run as the screens draw it. A queued run draws as scheduled. */
export type RunStatus =
  | "running"
  | "waiting"
  | "failed"
  | "succeeded"
  | "cancelled"
  | "scheduled"

export type Pool = "plan" | "api"

/** How a run of an agent starts. A webhook is an event. */
export type TriggerKind = "schedule" | "event" | "manual"

/**
 * One agent as the sidebar and the start dialog draw it. `toViewAgent` builds
 * it. The agent page has its own shapes in `agent-view.ts`.
 */
export type Agent = {
  id: string
  blurb: string
  file: string
  setup: boolean
  /** The env variables that are not set. With one, no run can start. */
  missingEnv: string[]
  pool: Pool
  model: string
  budget: string
  input: {
    label: string
    placeholder: string
    example: string
    required: boolean
  }
}

/** One run as the lists draw it. `toViewRun` builds it. */
export type Run = {
  id: string
  agent: string
  n: number
  status: RunStatus
  title: string
  trigger:
    | "Manual"
    | "Schedule"
    | "Webhook"
    | "Retry"
    | "Ticket"
    | "Follow-up"
    | "Reminder"
    | "Finding"
  started: string
  dur: string
  cost: string
  /** The cost in US dollars, for a sum over several runs. */
  costUsd: number
  tokens: string
  /** The result sentence. */
  summary: string
  /** Calendar day, YYYY-MM-DD, and start time, HH:MM, in the browser zone. */
  day: string
  time: string
  /** Duration in seconds, up to the time that the run was loaded. */
  secs: number
  /** The start of a run that has not ended, so its duration counts up. Else null. */
  liveSince: number | null
  /** What the agent found, or null when it gave no level. */
  level: ApiRun["resultLevel"]
  /** The label of the result, a short tag in front of the sentence. */
  label?: string
  /**
   * Why a failed run failed. The step is null when it failed before step 1.
   * `copy` says if a retry from the step can copy the workspace of the run.
   */
  fail?: {
    step: number | null
    message: string
    kind: ApiRun["failureKind"]
    copy?: WorkspaceCopy
    /** The typed cause, so a row can name the layer at a failed step. */
    cause?: NonNullable<ApiRun["failureCause"]>
  }
  /** The link of the result, such as a pull request. */
  link?: ResultLink
  /** The start form of another agent that the run offers, filled in. */
  handoff?: ApiRunHandoff
  transcript: string
}

export type WorkspaceCopy = NonNullable<ApiRun["workspace"]>["copy"]

/** The link of a result (M4 8, E4), with the words of its chip and button. */
export type ResultLink = { url: string; chip: string; open: string }

const pullRequest =
  /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/(\d+)(?:[/?#]|$)/

/** A pull request says its number. Any other link is a plain link. */
export function resultLink(url: string | null): ResultLink | null {
  if (url === null) return null
  const number = pullRequest.exec(url)?.[1]
  return number === undefined
    ? { url, chip: "Link", open: "Open link" }
    : { url, chip: `PR #${number}`, open: `Open PR #${number}` }
}

/** One bar of the strip of recent runs. */
export type StripState = "ok" | "fail" | "cancel" | "run" | "wait"

const pad = (n: number) => String(n).padStart(2, "0")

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
const DAY_MS = 86_400_000

// A calendar day is a YYYY-MM-DD text. The helpers read it in UTC, so the
// zone of the browser cannot move it.
const utc = (day: string) => new Date(`${day}T00:00:00Z`)

/** The calendar day of a time, in the zone of the browser. */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** The clock time of a time, HH:MM, in the zone of the browser. */
export function localTime(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export const addDays = (day: string, n: number) =>
  new Date(utc(day).getTime() + n * DAY_MS).toISOString().slice(0, 10)

export const weekday = (day: string) => WEEKDAYS[utc(day).getUTCDay()]

/** "27 Nov" */
export const dayMonth = (day: string) =>
  `${utc(day).getUTCDate()} ${MONTHS[utc(day).getUTCMonth()]}`

/** "Fri 27 Nov" */
export const dayLabel = (day: string) => `${weekday(day)} ${dayMonth(day)}`

/** Whole days from `today` to `day`. Negative for a day before it. */
const daysFrom = (today: string, day: string) =>
  Math.round((utc(day).getTime() - utc(today).getTime()) / DAY_MS)

/**
 * When a run started or a slot comes: "14:17" on this day, "Fri 14:17" up to
 * six days from it, "12 Nov 16:20" outside that week.
 */
export function startedLabel(day: string, time: string, today: string) {
  const distance = Math.abs(daysFrom(today, day))
  if (distance === 0) return time
  return distance < 7 ? `${weekday(day)} ${time}` : `${dayMonth(day)} ${time}`
}

/** The duration of a run that has not ended, at `nowMs`. */
export const liveDur = (since: number, nowMs: number) =>
  formatDuration((nowMs - since) / 1000)

const toStrip: Record<Exclude<RunStatus, "scheduled">, StripState> = {
  succeeded: "ok",
  failed: "fail",
  cancelled: "cancel",
  running: "run",
  waiting: "wait",
}

/**
 * The last runs of an agent, oldest first. A queued run has no bar: it has
 * no result and it does not run.
 */
export function stripOf(agent: string, runs: Run[], count = 11): StripState[] {
  const bars: StripState[] = []
  for (const run of [...runs].toSorted((a, b) => b.n - a.n)) {
    if (run.agent !== agent || run.status === "scheduled") continue
    bars.push(toStrip[run.status])
    if (bars.length === count) break
  }
  return bars.toReversed()
}

export function runStatusOf(state: ApiRunState): RunStatus {
  // A queued run looks like a scheduled entry (assumption A9).
  return state === "queued" ? "scheduled" : state
}

/**
 * A spend: "$1.25", "$0.004" under a cent, and "<$0.001" for a spend that
 * three decimals round to "$0.000", which reads as no spend at all.
 */
export function formatCost(usd: number): string {
  if (usd > 0 && usd < 0.0005) return "<$0.001"
  // Pick the form after the round, so $0.0097 reads "$0.01", not "$0.010".
  const mills = Math.round(usd * 1000) / 1000
  return mills > 0 && mills < 0.01 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`
}

const TRIGGER_WORD: Record<ApiRun["trigger"]["kind"], Run["trigger"]> = {
  manual: "Manual",
  schedule: "Schedule",
  webhook: "Webhook",
  retry: "Retry",
  ticket: "Ticket",
  followup: "Follow-up",
  reminder: "Reminder",
  finding: "Finding",
}

export function toViewRun(run: ApiRun, nowMs: number = Date.now()): Run {
  const created = new Date(run.startedAt ?? run.createdAt)
  const day = localDay(created)
  const time = localTime(created)
  let secs = 0
  if (run.startedAt) {
    const end = run.endedAt ? Date.parse(run.endedAt) : nowMs
    secs = Math.max(0, Math.round((end - Date.parse(run.startedAt)) / 1000))
  }
  const tokens =
    run.tokens.inputTokens +
    run.tokens.outputTokens +
    run.tokens.cacheReadTokens +
    run.tokens.cacheCreationTokens
  const message = run.failureMessage ?? ""
  const link = run.state === "succeeded" ? resultLink(run.resultUrl) : null
  return {
    id: run.id,
    agent: run.agentId,
    n: run.number,
    status: runStatusOf(run.state),
    title: run.title,
    trigger: TRIGGER_WORD[run.trigger.kind],
    started: startedLabel(day, time, localDay(new Date(nowMs))),
    dur: run.startedAt ? formatDuration(secs) : "",
    cost: formatCost(run.costUsd),
    costUsd: run.costUsd,
    tokens: String(tokens),
    summary: run.resultSentence ?? (message || run.title),
    day,
    time,
    secs,
    liveSince:
      run.startedAt !== null && run.endedAt === null
        ? Date.parse(run.startedAt)
        : null,
    level: run.resultLevel,
    ...(run.label ? { label: run.label } : {}),
    ...(run.state === "failed"
      ? {
          fail: {
            step: run.failedStep,
            message,
            kind: run.failureKind,
            ...(run.workspace ? { copy: run.workspace.copy } : {}),
            ...(run.failureCause ? { cause: run.failureCause } : {}),
          },
        }
      : {}),
    ...(link ? { link } : {}),
    ...(run.handoff ? { handoff: run.handoff } : {}),
    transcript: "",
  }
}

export const AT_BUDGET = {
  ask: "The agent asks you before it goes on.",
  queue: "New runs queue until the budget resets.",
} as const

/** "$5.00 each month" for the API pool, "$12.00 each week" for the plan pool. */
export function budgetLine(entry: ApiAgent): string {
  return entry.pool === "api"
    ? `$${entry.budget.usdPerMonth.toFixed(2)} each month`
    : `$${entry.budget.usdPerWeek.toFixed(2)} each week`
}

/**
 * The agents that the owner can start by hand: real agents with a manual
 * trigger. The start dialog lists them. With none, the start controls are
 * off.
 */
export function startableAgents(
  entries: readonly ApiAgentEntry[],
): ApiAgentEntry[] {
  return entries.filter(
    (entry) =>
      entry.kind === "agent" &&
      !entry.missingEnv &&
      entry.triggers.some((trigger) => trigger.kind === "manual"),
  )
}

export function toViewAgent(entry: ApiAgentEntry): Agent {
  const base = { id: entry.id, blurb: entry.description, file: entry.file }
  if (entry.kind === "placeholder") {
    return {
      ...base,
      setup: false,
      missingEnv: [],
      pool: "plan",
      model: "-",
      budget: "-",
      input: { label: "Input", placeholder: "", example: "", required: false },
    }
  }
  const manual = entry.triggers.find((t) => t.kind === "manual")
  return {
    ...base,
    setup: true,
    missingEnv: entry.missingEnv ?? [],
    pool: entry.pool,
    model: entry.model,
    budget: budgetLine(entry),
    input: {
      label: manual?.kind === "manual" ? (manual.input?.label ?? "Input") : "",
      placeholder: "",
      example: "",
      required:
        manual?.kind === "manual" ? (manual.input?.required ?? false) : false,
    },
  }
}

const FINISHED: ApiRunState[] = ["succeeded", "failed", "cancelled"]

export function averageCost(runs: ApiRun[]): string {
  const done = runs.filter((r) => FINISHED.includes(r.state))
  if (done.length === 0) return "-"
  return formatCost(done.reduce((sum, r) => sum + r.costUsd, 0) / done.length)
}
