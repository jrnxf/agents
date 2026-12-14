import {
  aboutDuration,
  averageSeconds,
  eventTrigger,
  homeAgentRow,
  isEventTrigger,
  type EventTrigger,
} from "./home-view"
import { memoryWords } from "./machine-view"
import {
  AT_BUDGET,
  budgetLine,
  formatCost,
  localDay,
  localTime,
  startedLabel,
  type Pool,
  type TriggerKind,
} from "./view"

// What the Settings and the Store tabs of the agent page show, from
// GET /api/agents/:id, GET /api/schedule, GET /api/usage, the newest runs and
// GET /api/agents/:id/store.
import type {
  ApiAgent,
  ApiAgentBudget,
  ApiLiveRun,
  ApiPlaceholder,
  ApiRun,
  ApiSchedule,
  ApiStoreEntry,
} from "@platform/http/api-types"

export type TriggerRow = {
  key: string
  kind: TriggerKind
  label: string
  detail: string
}

export type TriggerCard = {
  /** The word at the right of the card head: "schedule", "2 triggers". */
  aside: string
  triggers: TriggerRow[]
  next: string
  nextSub: string
  /** The usual length of a run: "about 4 min". */
  typical: string
}

const KIND_WORD = {
  schedule: "schedule",
  webhook: "webhook",
  manual: "manual",
  tickets: "tickets",
  reminder: "reminder",
  finding: "finding",
} as const

/** What starts a run of an event trigger, in a sentence or two. */
function eventDetail(trigger: EventTrigger): string {
  if (trigger.kind === "tickets") {
    return [
      `An approved ticket list of ${trigger.repositories === null ? "any repository of the GitHub App" : trigger.repositories.join(", ")} starts a run for each ready ticket.`,
      trigger.openPullRequestsWithoutCard.length === 0
        ? ""
        : `On ${trigger.openPullRequestsWithoutCard.join(", ")}, the run opens its pull request with no card. You still merge it.`,
    ]
      .filter(Boolean)
      .join(" ")
  }
  if (trigger.kind === "finding") {
    const where =
      trigger.repositories === null
        ? "any repository"
        : trigger.repositories.join(", ")
    return `A finding of the kind ${trigger.kinds.join(" or ")} in ${where} starts a run when it is seen ${trigger.atCount} ${trigger.atCount === 1 ? "time" : "times"}. It starts once until the finding comes back after a fix.`
  }
  if (trigger.kind === "reminder") {
    return [
      "A reminder that you or the agent set starts a run at its time.",
      trigger.checksInput ? "The agent checks the input." : "",
    ]
      .filter(Boolean)
      .join(" ")
  }
  if (trigger.kind === "webhook" && trigger.issueLabel !== null) {
    const { label, repository } = trigger.issueLabel
    const where = repository ?? "any repository that the GitHub App reaches"
    return `Your label "${label}" on an open issue of ${where} starts a run. Its pull request closes the issue.`
  }
  return [
    trigger.source === null
      ? "A signed delivery starts a run."
      : `A signed delivery to the shared webhook ${trigger.source} starts a run.`,
    trigger.checksInput ? "The agent checks the body." : "",
  ]
    .filter(Boolean)
    .join(" ")
}

/** The triggers of an agent, in the order of its file. */
export function triggerRows(
  entry: ApiAgent,
  schedules: ApiSchedule[],
): TriggerRow[] {
  return entry.triggers.map((trigger, index): TriggerRow => {
    const key = `${trigger.kind}-${index}`
    if (trigger.kind === "schedule") {
      // The id of a schedule holds the index of its trigger.
      const schedule = schedules.find((s) => s.id === `${entry.id}-s${index}`)
      return {
        key,
        kind: "schedule",
        label: schedule?.words ?? `Cron ${trigger.cron}`,
        detail: [
          `Cron ${trigger.cron} in ${trigger.timeZone}.`,
          `A slot that the service missed still runs up to ${trigger.catchUp} late.`,
          schedule?.paused ? "The schedule is paused." : "",
        ]
          .filter(Boolean)
          .join(" "),
      }
    }
    if (isEventTrigger(trigger)) {
      return {
        key,
        kind: "event",
        label: eventTrigger(trigger).label,
        detail: eventDetail(trigger),
      }
    }
    return {
      key,
      kind: "manual",
      label: "Manual start",
      detail:
        trigger.input === null
          ? "You start it. It takes no input."
          : `You start it with the input "${trigger.input.label}"${trigger.input.required ? "" : ", which is optional"}.`,
    }
  })
}

export function triggerCard(
  entry: ApiAgent,
  input: {
    schedules: ApiSchedule[]
    /** The newest runs of the agent. */
    runs: ApiRun[]
    live: ApiLiveRun[]
    nowMs: number
  },
): TriggerCard {
  const triggers = triggerRows(entry, input.schedules)
  // The Home row of the agent has the same "next run" words.
  const row = homeAgentRow(entry, input)
  const seconds = averageSeconds(input.runs)
  const first = entry.triggers[0]
  return {
    aside:
      entry.triggers.length === 1 && first
        ? KIND_WORD[first.kind]
        : `${entry.triggers.length} triggers`,
    triggers,
    next: row.next,
    nextSub: row.nextSub,
    typical: seconds === null ? "No finished run yet" : aboutDuration(seconds),
  }
}

export type PolicyRow = {
  tool: string
  rule: "auto" | "ask"
  /** "Read only" or "Writes", then what the tool does. */
  effect: string
  description: string
}

/** Each tool with its rule, after the defaults of spec 5.7. */
export function policyRows(entry: ApiAgent): PolicyRow[] {
  return entry.tools.map((tool) => ({
    tool: tool.name,
    rule: entry.policy[tool.name] ?? "ask",
    effect: tool.effect === "write" ? "Writes" : "Read only",
    description: tool.description,
  }))
}

export type ToolServer = { name: string; tools: number; note: string }

/** The tools by server: the part of a tool name before its first dot. */
export function toolServers(entry: ApiAgent): ToolServer[] {
  const servers = new Map<string, string[]>()
  for (const tool of entry.tools) {
    const dot = tool.name.indexOf(".")
    const server = dot < 0 ? tool.name : tool.name.slice(0, dot)
    const name = dot < 0 ? tool.name : tool.name.slice(dot + 1)
    servers.set(server, [...(servers.get(server) ?? []), name])
  }
  return [...servers].map(([name, names]) => ({
    name,
    tools: names.length,
    note: names.join(", "),
  }))
}

export type BudgetCard = {
  pool: Pool
  /** "API credits" or "plan limits", for the card head. */
  aside: string
  /** "claude-haiku-5-5 on monthly API credits" */
  title: string
  /** "$1.56 in November, estimate". Empty with no usage data. */
  used: string
  /** "$5.00 each month" */
  limit: string
  /** The used share of the budget, 0 to 100 and above. */
  percent: number
  atBudget: string
  maxTurns: number
}

const monthName = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  timeZone: "UTC",
})

function periodWords(budget: ApiAgentBudget): string {
  if (budget.period === "month") {
    return `in ${monthName.format(new Date(budget.periodStart))}`
  }
  return budget.periodFollowsPlan ? "in this plan window" : "in the last 7 days"
}

/** `budget` is the entry of the agent in GET /api/usage, when it has one. */
export function budgetCard(
  entry: ApiAgent,
  budget: ApiAgentBudget | undefined,
): BudgetCard {
  return {
    pool: entry.pool,
    aside: entry.pool === "plan" ? "plan limits" : "API credits",
    title: `${entry.model} on ${
      entry.pool === "plan" ? "Claude Max plan limits" : "monthly API credits"
    }`,
    used: budget
      ? `${formatCost(budget.spentUsd)} ${periodWords(budget)}, estimate`
      : "",
    limit: budgetLine(entry),
    percent:
      budget && budget.limitUsd > 0
        ? (budget.spentUsd / budget.limitUsd) * 100
        : 0,
    atBudget: AT_BUDGET[entry.budget.atBudget],
    maxTurns: entry.limits.maxTurns,
  }
}

const ORDINALS = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
  "ninth",
  "tenth",
]

/** The place of a placeholder in the build order, in words: "fourth". */
export function orderWord(placeholder: ApiPlaceholder): string {
  return ORDINALS[placeholder.order - 1] ?? `number ${placeholder.order}`
}

/** A sentence with one full stop at its end. */
export function sentence(text: string): string {
  const trimmed = text.trim()
  return trimmed === "" || /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

export type StoreRow = {
  key: string
  /** The value in one line, for the row. */
  value: string
  updated: string
  /** The value as the service gives it, for the editor. */
  raw: unknown
  /** The time of the last write, sent back with a save to catch a stale one. */
  updatedAt: string
  /** A warning when the agent wrote the key last, or null. */
  agentNote: string | null
}

const VALUE_LIMIT = 80

export function sizeWords(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  const kb = bytes / 1000
  if (kb < 1000) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} kB`
  return `${(kb / 1000).toFixed(1)} MB`
}

/**
 * A stored value in one line. A short value shows as its JSON. A long one
 * shows its kind and its size, as the row has no room for it.
 */
export function storeValue(value: unknown): string {
  const json = JSON.stringify(value) ?? "null"
  if (json.length <= VALUE_LIMIT) return json
  const size = sizeWords(new TextEncoder().encode(json).length)
  if (typeof value === "string") {
    return `${JSON.stringify(`${value.slice(0, 40)}…`)}, ${size}`
  }
  if (Array.isArray(value)) {
    return `${value.length.toLocaleString("en-US")} items, ${size}`
  }
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value).length
    return `${keys.toLocaleString("en-US")} ${keys === 1 ? "field" : "fields"}, ${size}`
  }
  return `${json.slice(0, VALUE_LIMIT)}…`
}

/** The keys of the store, in the order of the service. */
export function storeRows(
  entries: readonly ApiStoreEntry[],
  nowMs: number = Date.now(),
): StoreRow[] {
  const today = localDay(new Date(nowMs))
  return entries.map((entry) => {
    const at = new Date(entry.updatedAt)
    const updated = startedLabel(localDay(at), localTime(at), today)
    const when = localDay(at) === today ? `at ${updated}` : `on ${updated}`
    return {
      key: entry.key,
      value: storeValue(entry.value),
      updated,
      raw: entry.value,
      updatedAt: entry.updatedAt,
      // A key from before the service kept the writer has no note.
      agentNote:
        entry.writtenBy === "agent"
          ? `The agent wrote this key ${when}. Its next run can replace your value.`
          : null,
    }
  })
}

/* ------------------------------------------------------------------
   The Workspace card (M4 8, E3).
------------------------------------------------------------------ */

export type WorkspaceLimit = {
  key: "memory" | "cpus" | "disk" | "command" | "run" | "spend"
  value: string
  label: string
}

export type WorkspaceCard = {
  /** Null: each run gets its repository at its start. */
  repository: string | null
  branch: string
  /** The rule of the call that opens the PR of a run. Null: the agent opens none. */
  pullRequest: "auto" | "ask" | null
  /**
   * The repositories where a ticket run opens its PR with no card (ticket
   * loop spec 5.5). Empty unless the rule is "ask".
   */
  pullRequestCleared: string[]
  /** The highest network level of a run of the agent. */
  maxNetwork: "none" | "limited" | "full"
  /** The hosts that the agent file adds to level `limited`. */
  hosts: string[]
  limits: WorkspaceLimit[]
  /** "7 days" */
  keep: string
  /** On the plan pool, the spend cap counts plan usage at API prices. */
  pool: "plan" | "api"
}

/** "$5" for whole dollars, else "$2.50". */
function dollarWords(usd: number): string {
  return Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`
}

/** "10m" for whole minutes, else "90s". */
function secondsWords(seconds: number): string {
  return seconds >= 60 && seconds % 60 === 0
    ? `${seconds / 60}m`
    : `${seconds}s`
}

export function workspaceCard(entry: ApiAgent): WorkspaceCard | null {
  const { workspace } = entry
  if (workspace === null) return null
  const { limits } = workspace
  return {
    repository: workspace.repository,
    branch: workspace.branch,
    pullRequest: workspace.pullRequest,
    pullRequestCleared:
      workspace.pullRequest === "ask"
        ? entry.triggers.flatMap((trigger) =>
            trigger.kind === "tickets"
              ? trigger.openPullRequestsWithoutCard
              : [],
          )
        : [],
    maxNetwork: workspace.maxNetwork,
    // A host that the agent file names twice shows once.
    hosts: [...new Set(workspace.egress)],
    limits: [
      { key: "memory", value: memoryWords(limits.memoryMb), label: "Memory" },
      {
        key: "cpus",
        value: String(limits.cpus),
        label: limits.cpus === 1 ? "Processor" : "Processors",
      },
      { key: "disk", value: `${limits.diskGb} GiB`, label: "Disk" },
      {
        key: "command",
        value: secondsWords(limits.commandSec),
        label: "One command",
      },
      { key: "run", value: `${entry.limits.maxMinutes}m`, label: "One run" },
      { key: "spend", value: dollarWords(limits.maxUsd), label: "Spend cap" },
    ],
    keep: `${workspace.keepDays} ${workspace.keepDays === 1 ? "day" : "days"}`,
    pool: entry.pool,
  }
}
