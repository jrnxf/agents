// The limit records of a budget hold (docs/specs/run-failure.md 2.3): the
// limit that holds a queued run, and the other budget limits of its agent as
// context. The failure view reads them, and the push names the scope of the
// held one.

import {
  limitRecord,
  type FailureCause,
  type LimitName,
  type LimitRecord,
} from "../runs/failure-cause"
import {
  poolCapReason,
  type AgentBudget,
  type BudgetReason,
  type BudgetView,
} from "./rules"

import type { BudgetOverride } from "../db/budget-overrides"

export const limitOfReason: Record<BudgetReason, LimitName> = {
  agent: "agent_budget",
  ceiling: "plan_ceiling",
  "agent-share": "agent_share",
  "api-cap": "api_cap",
}

/** The limit records of a run that the budget holds, the held one first. */
export function holdLimits(input: {
  reason: BudgetReason
  view: BudgetView
  budget: AgentBudget
  planCeiling: number
  overrides: ReadonlyMap<BudgetReason, BudgetOverride>
}): LimitRecord[] {
  const { reason, view, budget, overrides } = input
  const window = view.pool === "plan" ? "week" : "month"
  const override = (of: BudgetReason) => {
    const found = overrides.get(of)
    return found === undefined
      ? null
      : { by: found.by, at: found.at.toISOString() }
  }
  const records: LimitRecord[] = []
  if (view.pool === "plan" && view.ceiling.reached) {
    records.push(
      limitRecord("plan_ceiling", {
        held: reason === "ceiling",
        used: view.ceiling.utilization,
        max: input.planCeiling,
        unit: "fraction",
        window: view.ceiling.window,
        resetsAt: view.ceiling.resetsAt,
        queued: true,
        override: override("ceiling"),
      }),
    )
  }
  const capReason = poolCapReason(view.pool)
  if (view.poolCap.limitUsd !== null) {
    records.push(
      limitRecord(limitOfReason[capReason], {
        held: reason === capReason,
        used: view.poolCap.spentUsd,
        max: view.poolCap.limitUsd,
        unit: "usd",
        window,
        resetsAt: budget.period.end,
        queued: true,
        override: override(capReason),
      }),
    )
  }
  records.push(
    limitRecord("agent_budget", {
      held: reason === "agent",
      used: view.spentUsd,
      max: view.limitUsd,
      unit: "usd",
      window,
      resetsAt: budget.period.end,
      pool: view.pool,
      queued: true,
      override: override("agent"),
    }),
  )
  return records.toSorted((a, b) => Number(b.held) - Number(a.held))
}

/** The cause of a budget hold. */
export function holdCause(limits: LimitRecord[]): FailureCause {
  return {
    layer: "budget",
    status: null,
    errorType: null,
    upstreamRequestId: null,
    requestId: null,
    limits,
  }
}

/** The name of a plan window for a person: "7-day" for seven_day. */
export function windowName(window: string | null): string {
  if (window === "five_hour") return "5-hour"
  if (window === "seven_day") return "7-day"
  return window ?? "plan"
}

export function usdText(value: number | null): string {
  return value === null ? "an unknown amount" : `$${value.toFixed(2)}`
}

export function percentText(value: number | null): string {
  return value === null ? "an unknown share" : `${Math.round(value * 100)}%`
}

/**
 * The sentence of a queued run that the budget holds, for the feed. Its
 * time is in the limit record, as the page shows it in the time zone of
 * the viewer. Undefined for no hold.
 */
export function budgetHoldSentence(
  cause: FailureCause | null | undefined,
): string | undefined {
  const held = cause?.limits.find((limit) => limit.held)
  if (held === undefined) return undefined
  const period = held.window === "month" ? "this month" : "this week"
  switch (held.limit) {
    case "plan_ceiling":
      return `Waits for the Claude account. It used ${percentText(held.used)} of its ${windowName(held.window)} window, and agents stop at ${percentText(held.max)}.`
    case "agent_share":
      return `Waits for the agents share of the plan. All plan-pool agents spent ${usdText(held.used)} of ${usdText(held.max)} ${period} (AGENT_PLAN_USD_PER_WEEK).`
    case "api_cap":
      return `Waits for API credits. All API-pool agents spent ${usdText(held.used)} of ${usdText(held.max)} ${period} (API_CREDIT_MONTHLY_USD).`
    default:
      return `Waits for the budget of the agent. It spent ${usdText(held.used)} of ${usdText(held.max)} ${period}.`
  }
}
