// The push of a budget hold, ask or pause (docs/specs/run-failure.md 5). The
// title names the scope of the held limit. A limit of the account or of a
// pool holds every agent of the pool, so the queued holds of one limit and
// one reset time make one push that names each agent. A hold of one agent
// makes one push for that agent. An ask has its own approval, so each ask is
// one push. The text holds names and numbers only.

import { percentText, usdText, windowName } from "../budget/hold"
import { approvalUrl, runUrl } from "./urls"

import type { BudgetNotice } from "../budget/enforce"
import type { LimitRecord } from "../runs/failure-cause"

export type BudgetPush = { title: string; body: string; url: string }

export type HeldRun = {
  runId: string
  agentId: string
  runNumber?: number
  budget: BudgetNotice
}

/** The page of all runs: the push of many runs opens it. */
const runsUrl = "/runs"

/** A list of names for a sentence: "a", "a and b", "a, b and c". */
function namesText(names: string[]): string {
  const shown = names.length > 4 ? names.slice(0, 3) : names
  const rest = names.length - shown.length
  const items = rest > 0 ? [...shown, `${rest} more agents`] : shown
  if (items.length <= 1) return items.join("")
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`
}

function runText(runNumber: number | undefined): string {
  return runNumber === undefined ? "a run" : `run ${runNumber}`
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * A reset time for a person, in the time zone of the host: "23:00" on the
 * same day, "Thu 14:00" within 6 days, else "Jan 1".
 */
export function resetText(iso: string, now: Date, timeZone?: string): string {
  const at = new Date(iso)
  const day = (date: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone }).format(date)
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at)
  if (day(at) === day(now)) return time
  if (at.getTime() - now.getTime() < 6 * 24 * 60 * 60 * 1000) {
    const weekday = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
    }).format(at)
    return `${weekday} ${time}`
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
  }).format(at)
}

/** The month of a budget period that ends at `end`: "December". */
function periodMonth(end: string | null, now: Date, timeZone?: string): string {
  const inPeriod = end === null ? now : new Date(new Date(end).getTime() - 1)
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "long" }).format(
    inPeriod,
  )
}

/** True when the agent budget of the hold has room, or the agent has none. */
function ownBudgetFine(limits: LimitRecord[] | undefined): boolean {
  const own = limits?.find((limit) => limit.limit === "agent_budget")
  if (own === undefined) return false
  if (own.max === null) return true
  return own.used !== null && own.used < own.max
}

/**
 * The push of one budget hold, ask or pause. `runs` holds the queued runs of
 * one group, the first one for an ask or a pause.
 */
export function budgetPushText(
  runs: HeldRun[],
  options: { now: Date; timeZone?: string },
): BudgetPush {
  const [first] = runs
  if (first === undefined) throw new Error("A budget push needs a run.")
  const { budget } = first
  const { now, timeZone } = options
  const until =
    budget.resumeAt === null
      ? ""
      : ` until ${resetText(budget.resumeAt, now, timeZone)}`
  const period = budget.pool === "api" ? "month" : "week"
  const ask = budget.action === "ask"
  const agents = [...new Set(runs.map((run) => run.agentId))]
  const wait = agents.length === 1 ? "waits" : "wait"
  // Who waits, or who asks: the last sentence of a hold of a pool or more.
  const waits = ask
    ? `${capital(runText(first.runNumber))} of ${first.agentId} asks to go on.`
    : `${namesText(agents)} ${wait}${until}.`
  const url = ask
    ? approvalUrl(first.runId)
    : runs.length === 1
      ? runUrl(first.runId)
      : runsUrl

  switch (budget.reason) {
    case "rejected": {
      const resumes =
        budget.resumeAt === null
          ? "when the window frees up"
          : `at ${resetText(budget.resumeAt, now, timeZone)}`
      return {
        title: `The plan paused ${runText(first.runNumber)}`,
        body: `The ${windowName(budget.window)} window is full. ${first.agentId} resumes ${resumes}.`,
        url,
      }
    }
    case "ceiling": {
      const fine = runs.every((run) => ownBudgetFine(run.budget.limits))
      const own = fine
        ? agents.length === 1
          ? " Its own budget is fine."
          : " Their own budgets are fine."
        : ""
      return {
        title: ask
          ? `Account at ${percentText(budget.utilization)}: ${runText(first.runNumber)} asks to go on`
          : `Account at ${percentText(budget.utilization)}: agent runs wait`,
        body: `Your Claude account used ${percentText(budget.utilization)} of its ${windowName(budget.window)} window. Agents stop at ${percentText(budget.ceiling)}. ${waits}${ask ? "" : own}`,
        url,
      }
    }
    case "agent-share":
      return {
        title: "Agents used their share of the plan",
        body: `All plan-pool agents spent ${usdText(budget.spentUsd)} of ${usdText(budget.limitUsd)} this week (AGENT_PLAN_USD_PER_WEEK). ${waits}`,
        url,
      }
    case "api-cap":
      return {
        title: `API credits for ${periodMonth(budget.resumeAt, now, timeZone)} are used`,
        body: `All API-pool agents spent ${usdText(budget.spentUsd)} of ${usdText(budget.limitUsd)} this month. ${waits}`,
        url,
      }
    case "agent": {
      const numbers = runs
        .map((run) => run.runNumber)
        .filter((n): n is number => n !== undefined)
      const held =
        runs.length === 1
          ? `${capital(runText(first.runNumber))} ${ask ? "asks to go on" : `waits${until}, or raise its budget`}.`
          : numbers.length === runs.length
            ? `Runs ${namesText(numbers.map(String))} wait${until}, or raise its budget.`
            : `${runs.length} runs wait${until}, or raise its budget.`
      return {
        title: `${first.agentId} used its ${period === "month" ? "monthly" : "weekly"} budget`,
        body: `It spent ${usdText(budget.spentUsd)} of ${usdText(budget.limitUsd)} this ${period}. ${held}`,
        url,
      }
    }
  }
}

export type BudgetPusher = {
  push(run: HeldRun & { approvalId?: string }): void
  /** The run left its hold: it runs, or it ended. */
  release(runId: string): void
  stop(): void
}

/**
 * Sends the budget pushes. A queued hold waits `groupMs` for the other holds
 * of its group: the same limit and the same reset time, and for the agent
 * budget the same agent. Then one push names them all. A later hold of a
 * group that was sent sends nothing while a run of that push still waits.
 * A run that leaves its hold (release) drops out of a pending group, and an
 * empty group sends nothing.
 */
export function createBudgetPusher(options: {
  deliver: (push: BudgetPush) => void
  groupMs?: number
  timeZone?: string
  clock?: () => Date
}): BudgetPusher {
  const groupMs = options.groupMs ?? 2000
  const clock = options.clock ?? (() => new Date())
  const pending = new Map<
    string,
    { runs: HeldRun[]; timer: ReturnType<typeof setTimeout> }
  >()
  // The keys that sent, each with the runs that it holds now. A held run is
  // checked again and again, so a key stays until each of its runs leaves
  // its hold (release). A key with no reset time is then free for the next
  // hold. It holds the newest keys only.
  const sent = new Map<string, Set<string>>()
  const sentLimit = 1000

  function claim(key: string, runIds: string[]): boolean {
    if (sent.has(key)) return false
    sent.set(key, new Set(runIds))
    if (sent.size > sentLimit) {
      const oldest = sent.keys().next().value
      if (oldest !== undefined) sent.delete(oldest)
    }
    return true
  }

  function send(runs: HeldRun[]): void {
    options.deliver(
      budgetPushText(runs, {
        now: clock(),
        ...(options.timeZone === undefined
          ? {}
          : { timeZone: options.timeZone }),
      }),
    )
  }

  return {
    push(run) {
      const { budget } = run
      if (budget.action === "ask") {
        const key = `ask:${run.approvalId ?? `${run.runId}:${budget.reason}`}`
        if (claim(key, [run.runId])) send([run])
        return
      }
      if (budget.action === "paused") {
        const key = `paused:${run.runId}:${budget.resumeAt}`
        if (claim(key, [run.runId])) send([run])
        return
      }
      const scope = budget.reason === "agent" ? run.agentId : "all"
      const key = `queued:${budget.reason}:${scope}:${budget.resumeAt}`
      const held = sent.get(key)
      if (held !== undefined) {
        held.add(run.runId)
        return
      }
      const group = pending.get(key)
      if (group !== undefined) {
        if (!group.runs.some((held) => held.runId === run.runId)) {
          group.runs.push(run)
        }
        return
      }
      const timer = setTimeout(() => {
        const done = pending.get(key)
        pending.delete(key)
        if (
          done !== undefined &&
          claim(
            key,
            done.runs.map((held) => held.runId),
          )
        ) {
          send(done.runs)
        }
      }, groupMs)
      pending.set(key, { runs: [run], timer })
    },
    release(runId) {
      for (const [key, runIds] of sent) {
        runIds.delete(runId)
        if (runIds.size === 0) sent.delete(key)
      }
      for (const [key, group] of pending) {
        group.runs = group.runs.filter((held) => held.runId !== runId)
        if (group.runs.length === 0) {
          clearTimeout(group.timer)
          pending.delete(key)
        }
      }
    },
    stop() {
      for (const group of pending.values()) clearTimeout(group.timer)
      pending.clear()
    },
  }
}
