// Adapters from the API shapes to the shapes the screens draw. They keep the
// look of the settled UI while the data comes from the service.
import type {
  ApiAgentEntry,
  ApiRun,
  ApiRunState,
  ApiTrigger,
} from "@platform/http/api-types"

import type { Agent, Run, RunStatus } from "../lib/data"
import { fmtDur, startedLabel } from "../lib/data"

const pad = (n: number) => String(n).padStart(2, "0")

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
  const day = `${created.getFullYear()}-${pad(created.getMonth() + 1)}-${pad(created.getDate())}`
  const time = `${pad(created.getHours())}:${pad(created.getMinutes())}`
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
    started: startedLabel(day, time),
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

const AT_BUDGET = {
  ask: "The agent asks you before it goes on.",
  queue: "New runs queue until the budget resets.",
} as const

export function toViewAgent(entry: ApiAgentEntry): Agent {
  const base = {
    id: entry.id,
    blurb: entry.description,
    file: `agents/${entry.id}.ts`,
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
