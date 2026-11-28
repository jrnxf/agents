// The budget rules of spec 5.10, as pure functions: no database, no clock.
// platform/budget/enforce.ts reads the numbers and acts on the decisions.
//
// - Each agent has a budget in dollars: for each 7-day window of the plan
//   (plan pool), or for each calendar month (API pool). Its spend is the sum
//   of the `total_cost_usd` of its runs in the period (risk R7, the pick of
//   the owner on 2026-11-28), plus the meter of its live streams.
// - At its budget, an `ask` agent asks the owner at the next step of a run.
//   A `queue` agent holds its new runs in `queued`.
// - The global ceiling is a share of each plan window, from the utilization
//   of the whole account. At the ceiling, no plan-pool run starts, and a live
//   plan-pool run asks at its next step.
// - The pool cap is a dollar cap on all agents of one pool together: the
//   agent share of the plan window (`agent-share`) or the API credits of the
//   month (`api-cap`). It acts as the ceiling does, and it ignores the
//   `atBudget` of the agent.

import type { AtBudget, Pool } from "../define"
import type { TokenCounts } from "../runtime/events"
import { costWeight } from "../runtime/map-events"
import {
  monthPeriod,
  planPeriod,
  sampleExpiresAt,
  type Period,
} from "./samples"

/**
 * Why a run stops at its budget: its own budget, the global ceiling, the
 * dollar cap of all plan-pool agents, or the dollar cap of the API pool.
 */
export type BudgetReason = "agent" | "ceiling" | "agent-share" | "api-cap"

/** The reason of the pool cap that applies to a pool. */
export function poolCapReason(pool: Pool): "agent-share" | "api-cap" {
  return pool === "plan" ? "agent-share" : "api-cap"
}

type Price = {
  /** USD for each million input tokens. */
  input: number
  /** A higher input price for a long prompt. */
  longPrompt?: { aboveTokens: number; input: number }
}

/**
 * The input prices of the Anthropic price list, cached by the claude-api
 * skill on 2026-11-03. The other token kinds follow from the ratios of
 * costWeight. Only the estimate of an open query uses them: the cost of a
 * finished query is the `total_cost_usd` of the SDK.
 */
const inputPrices: Record<string, Price> = {
  "claude-fable-5-2": { input: 8 },
  "claude-fable-5-1": { input: 10 },
  "claude-fable-5": { input: 10 },
  "claude-mythos-5-2": { input: 8 },
  "claude-mythos-5-1": { input: 10 },
  "claude-opus-5-5": { input: 4 },
  "claude-opus-5": { input: 5 },
  "claude-opus-4-8": { input: 5 },
  "claude-opus-4-7": { input: 5 },
  "claude-opus-4-6": { input: 5 },
  "claude-sonnet-5-5": { input: 2 },
  "claude-sonnet-5": { input: 2 },
  "claude-sonnet-4-6": { input: 3 },
  "claude-haiku-5-5": {
    input: 0.1,
    longPrompt: { aboveTokens: 100_000, input: 0.5 },
  },
  "claude-haiku-4-5": { input: 1 },
}

const highestPrice = Math.max(
  ...Object.values(inputPrices).map((price) => price.input)
)

// The longest id that the model starts with, so a dated id such as
// claude-haiku-4-5-20251001 takes the price of its family.
function priceOf(model: string): Price | null {
  let best: [string, Price] | null = null
  for (const entry of Object.entries(inputPrices)) {
    const [id] = entry
    if (model !== id && !model.startsWith(`${id}-`)) continue
    if (best === null || id.length > best[0].length) best = entry
  }
  return best?.[1] ?? null
}

/**
 * USD for each million input tokens. An unknown model takes the highest
 * price of the table, so the estimate errs high.
 */
export function inputPriceUsdPerMTok(model: string): number {
  return priceOf(model)?.input ?? highestPrice
}

/** The prompt of a model call: the input tokens and the cache tokens. */
export function promptTokens(tokens: TokenCounts): number {
  return (
    tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheCreationTokens
  )
}

/** True when the prompt is long enough for the higher input price. */
export function isLongPrompt(model: string, tokens: TokenCounts): boolean {
  const longPrompt = priceOf(model)?.longPrompt
  return (
    longPrompt !== undefined && promptTokens(tokens) > longPrompt.aboveTokens
  )
}

/**
 * An estimate of the cost of the token counts of a query that has no
 * result yet. The counts do not split the cache writes, so each counts as a
 * 1-hour write, the dearer kind. Cache reads count at 0.1 times input, which
 * is high for the models that bill them lower. Only the first step of a
 * model call has the prompt tokens, so the caller can pass `longPrompt` from
 * that step for the later steps of the same call.
 */
export function estimateCostUsd(
  model: string,
  tokens: TokenCounts,
  longPrompt: boolean = isLongPrompt(model, tokens)
): number {
  const price = priceOf(model)
  const input =
    price === null
      ? highestPrice
      : longPrompt && price.longPrompt !== undefined
        ? price.longPrompt.input
        : price.input
  const weight = costWeight({
    inputTokens: tokens.inputTokens,
    outputTokens: tokens.outputTokens,
    cacheReadTokens: tokens.cacheReadTokens,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: tokens.cacheCreationTokens,
  })
  return (weight * input) / 1_000_000
}

export type WindowSample = {
  window: string | null
  /** A fraction from 0 to 1. */
  utilization: number | null
  resetsAt: Date | null
  /** When the event log stored the sample. */
  sampledAt: Date
}

export type CeilingState =
  | { reached: false }
  | {
      reached: true
      window: string
      utilization: number
      /** When the window frees up. Null when the sample named no time. */
      resetsAt: Date | null
    }

/**
 * The global ceiling: the newest sample of a plan window is at or above
 * `planCeiling`. A sample of a window that has reset since is old, so it
 * does not count. A sample with no reset time is old after the length of
 * its window (sampleExpiresAt). Of the windows at the ceiling, the one that frees up last
 * is named, as it holds the runs the longest.
 */
export function ceilingState(
  samples: readonly WindowSample[],
  planCeiling: number,
  now: Date
): CeilingState {
  let worst: CeilingState = { reached: false }
  for (const sample of samples) {
    const { utilization, resetsAt } = sample
    if (utilization === null || utilization < planCeiling) continue
    if (sampleExpiresAt(sample).getTime() <= now.getTime()) continue
    const later =
      !worst.reached ||
      (worst.resetsAt !== null &&
        (resetsAt === null || resetsAt.getTime() > worst.resetsAt.getTime()))
    if (later) {
      worst = {
        reached: true,
        window: sample.window ?? "",
        utilization,
        resetsAt,
      }
    }
  }
  return worst
}

export type AgentBudget = {
  pool: Pool
  atBudget: AtBudget
  limitUsd: number
  /** The period of the spend, as [start, end). */
  period: Period
}

type BudgetFields =
  | { pool: "plan"; budget: { usdPerWeek: number; atBudget: AtBudget } }
  | { pool: "api"; budget: { usdPerMonth: number; atBudget: AtBudget } }

/**
 * The budget of an agent now. The plan-pool period is the one of the Usage
 * screen (samples.ts), so both show the same spend.
 */
export function budgetOf(
  agent: BudgetFields,
  sevenDayResetsAt: Date | null,
  now: Date
): AgentBudget {
  if (agent.pool === "plan") {
    const { start, end } = planPeriod(sevenDayResetsAt, now)
    return {
      pool: "plan",
      atBudget: agent.budget.atBudget,
      limitUsd: agent.budget.usdPerWeek,
      period: { start, end },
    }
  }
  return {
    pool: "api",
    atBudget: agent.budget.atBudget,
    limitUsd: agent.budget.usdPerMonth,
    period: monthPeriod(now),
  }
}

/** What the rules read about one agent at one moment. */
export type BudgetView = {
  pool: Pool
  atBudget: AtBudget
  spentUsd: number
  limitUsd: number
  ceiling: CeilingState
  /**
   * All agents of the pool together in the period of the budget, against
   * the dollar cap of the pool. A null limit means no cap.
   */
  poolCap: PoolCap
}

export type PoolCap = { spentUsd: number; limitUsd: number | null }

export type StartDecision =
  | { kind: "start" }
  /** The run stays `queued` and takes no slot. */
  | { kind: "hold"; reason: BudgetReason }
  /**
   * The run starts, and the live check asks the owner at its first tool
   * call (enforce.ts). A stored ask before the first stream would take the
   * seq of the first event.
   */
  | { kind: "ask"; reason: "agent" }

function atLimit(view: BudgetView): boolean {
  return view.spentUsd >= view.limitUsd
}

function atCeiling(view: BudgetView): boolean {
  return view.pool === "plan" && view.ceiling.reached
}

function atPoolCap(view: BudgetView): boolean {
  const { spentUsd, limitUsd } = view.poolCap
  return limitUsd !== null && spentUsd >= limitUsd
}

/** The check of a new run before it takes a slot. */
export function startDecision(view: BudgetView): StartDecision {
  // Criterion 21: at the ceiling no plan-pool run starts, ask or queue.
  if (atCeiling(view)) return { kind: "hold", reason: "ceiling" }
  // Spec 5.10: at a pool cap no run of the pool starts, ask or queue.
  if (atPoolCap(view)) {
    return { kind: "hold", reason: poolCapReason(view.pool) }
  }
  if (!atLimit(view)) return { kind: "start" }
  return view.atBudget === "queue"
    ? { kind: "hold", reason: "agent" }
    : { kind: "ask", reason: "agent" }
}

export type LiveDecision =
  { kind: "go" } | { kind: "ask"; reason: BudgetReason }

/**
 * The check at the next step of a live run. `approved` holds the reasons
 * that the owner already let this run go past. The ceiling and the pool cap
 * ask for a `queue` agent too. A `queue` agent holds only
 * its new runs, so its live run goes on at its budget.
 */
export function liveDecision(
  view: BudgetView,
  approved: ReadonlySet<BudgetReason>
): LiveDecision {
  if (atCeiling(view) && !approved.has("ceiling")) {
    return { kind: "ask", reason: "ceiling" }
  }
  const capReason = poolCapReason(view.pool)
  if (atPoolCap(view) && !approved.has(capReason)) {
    return { kind: "ask", reason: capReason }
  }
  if (atLimit(view) && view.atBudget === "ask" && !approved.has("agent")) {
    return { kind: "ask", reason: "agent" }
  }
  return { kind: "go" }
}

/**
 * The pause when a rejection named no reset time ahead. No data gives this
 * value: it is a guess, marked for the owner. A run that the plan rejects
 * again pauses again.
 */
export const fallbackPauseMs = 60 * 60 * 1000

/**
 * The end of the pause after a rejection by the plan: the reset time of the
 * window (unix seconds), or the fallback when it is unknown or past.
 */
export function pauseUntil(resetsAt: number | null, now: Date): Date {
  const at = resetsAt === null ? null : resetsAt * 1000
  return at !== null && at > now.getTime()
    ? new Date(at)
    : new Date(now.getTime() + fallbackPauseMs)
}

const minRecheckMs = 60 * 1000
const maxRecheckMs = 60 * 60 * 1000

/**
 * When to check the held runs again with no event: at the earliest time
 * that can free one, at least one minute and at most one hour ahead. The
 * last 7 days have no end time, and their spend falls as runs age out, so
 * the check comes each hour. The end of a run checks them too.
 */
export function nextRecheck(times: readonly (Date | null)[], now: Date): Date {
  let at = now.getTime() + maxRecheckMs
  for (const time of times) {
    if (time !== null) at = Math.min(at, time.getTime())
  }
  return new Date(Math.max(at, now.getTime() + minRecheckMs))
}

/** The estimate of the USD that the live streams spent so far. */
export type LiveSpend = {
  agent(agentId: string): number
  pool(pool: Pool): number
}

export const noLiveSpend: LiveSpend = { agent: () => 0, pool: () => 0 }
