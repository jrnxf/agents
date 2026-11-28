// Adapters from the API shapes to the shapes the screens draw. They keep the
// look of the settled UI while the data comes from the service.
import type {
  ApiAgentEntry,
  ApiRun,
  ApiRunState,
  ApiTrigger,
} from "@platform/http/api-types"

/** The state of a run as the screens draw it. A queued run draws as scheduled. */
export type RunStatus =
  "running" | "waiting" | "failed" | "succeeded" | "cancelled" | "scheduled"

export type Pool = "plan" | "api"

/** One agent as the screens draw it. `toViewAgent` builds it. */
export type Agent = {
  id: string
  blurb: string
  file: string
  setup: boolean
  trigger: {
    kind: "schedule" | "event" | "manual"
    label: string
    detail: string
  }
  next: string
  nextSub: string
  pool: Pool
  model: string
  avgCost: string
  avgDur: string
  budget: string
  used: string
  usedPct: number
  atLimit: string
  policy: { tool: string; rule: "auto" | "ask"; note: string }[]
  mcp: { name: string; tools: number; note: string }[]
  kv: { key: string; value: string; updated: string }[]
  stripNote: string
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
  trigger: "Manual" | "Schedule" | "Webhook" | "Retry"
  started: string
  dur: string
  cost: string
  tokens: string
  /** The result sentence. */
  summary: string
  /** Calendar day, YYYY-MM-DD, and start time, HH:MM, in the browser zone. */
  day: string
  time: string
  /** Duration in seconds. */
  secs: number
  /** Runs with the same fold label fold into one line in the feed. */
  fold?: string
  /** The failed step, for a failed run. */
  fail?: { step: number; tool: string; message: string }
  transcript: string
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

export const fmtDur = (secs: number) =>
  `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`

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
  for (const run of [...runs].sort((a, b) => b.n - a.n)) {
    if (run.agent !== agent || run.status === "scheduled") continue
    bars.push(toStrip[run.status])
    if (bars.length === count) break
  }
  return bars.reverse()
}

export function runStatusOf(state: ApiRunState): RunStatus {
  // T39: a queued run needs its own look. It borrows the scheduled one.
  return state === "queued" ? "scheduled" : state
}

export function formatCost(usd: number): string {
  return usd > 0 && usd < 0.01 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`
}

const TRIGGER_WORD: Record<ApiRun["trigger"]["kind"], Run["trigger"]> = {
  manual: "Manual",
  schedule: "Schedule",
  webhook: "Webhook",
  retry: "Retry",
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
  return {
    id: run.id,
    agent: run.agentId,
    n: run.number,
    status: runStatusOf(run.state),
    title: run.title,
    trigger: TRIGGER_WORD[run.trigger.kind],
    started: startedLabel(day, time, localDay(new Date(nowMs))),
    dur: run.startedAt ? fmtDur(secs) : "",
    cost: formatCost(run.costUsd),
    tokens: String(tokens),
    summary: run.resultSentence ?? (message || run.title),
    day,
    time,
    secs,
    ...(run.foldLabel ? { fold: run.foldLabel } : {}),
    ...(run.state === "failed"
      ? // The API has no failed tool name yet. T18 may add it.
        { fail: { step: run.failedStep ?? 0, tool: "", message } }
      : {}),
    transcript: "",
  }
}

function toViewTrigger(trigger: ApiTrigger | undefined): Agent["trigger"] {
  if (!trigger) return { kind: "manual", label: "Manual start", detail: "" }
  if (trigger.kind === "schedule") {
    return {
      kind: "schedule",
      label: "Schedule",
      detail: `${trigger.cron} (${trigger.timeZone})`,
    }
  }
  if (trigger.kind === "webhook") {
    return {
      kind: "event",
      label: "Webhook",
      detail: "Starts when a signed delivery arrives.",
    }
  }
  return {
    kind: "manual",
    label: "Manual start",
    detail: trigger.input ? `You start it with ${trigger.input.label}.` : "",
  }
}

export const AT_BUDGET = {
  ask: "The agent asks you before it goes on.",
  queue: "New runs queue until the budget resets.",
} as const

export function toViewAgent(entry: ApiAgentEntry): Agent {
  const base = {
    id: entry.id,
    blurb: entry.description,
    file: entry.file,
    // T21/T39: replace with the API
    next: "-",
    nextSub: "",
    avgCost: "-",
    avgDur: "-",
    // T32/T33: replace with the API
    used: "No usage data yet",
    usedPct: 0,
    // T37: replace with the API
    kv: [],
    stripNote: "",
  }
  if (entry.kind === "placeholder") {
    return {
      ...base,
      setup: false,
      trigger: { kind: "manual", label: "Not set up", detail: "" },
      pool: "plan",
      model: "-",
      budget: "-",
      atLimit: "-",
      policy: [],
      mcp: [],
      input: { label: "Input", placeholder: "", example: "", required: false },
    }
  }
  const manual = entry.triggers.find((t) => t.kind === "manual")
  const budgetLine =
    entry.pool === "api"
      ? `$${entry.budget.usdPerMonth.toFixed(2)} each month`
      : `$${entry.budget.usdPerWeek.toFixed(2)} each week`
  const servers = new Map<string, string[]>()
  for (const tool of entry.tools) {
    const dot = tool.name.indexOf(".")
    const server = dot < 0 ? tool.name : tool.name.slice(0, dot)
    const name = dot < 0 ? tool.name : tool.name.slice(dot + 1)
    servers.set(server, [...(servers.get(server) ?? []), name])
  }
  return {
    ...base,
    setup: true,
    trigger: toViewTrigger(entry.triggers[0]),
    pool: entry.pool,
    model: entry.model,
    budget: budgetLine,
    atLimit: AT_BUDGET[entry.budget.atBudget],
    policy: entry.tools.map((tool) => ({
      tool: tool.name,
      rule: entry.policy[tool.name] ?? "ask",
      note: tool.effect === "write" ? "Writes" : "Read only",
    })),
    mcp: [...servers].map(([name, names]) => ({
      name,
      tools: names.length,
      note: names.join(", "),
    })),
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
