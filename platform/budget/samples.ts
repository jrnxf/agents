// Usage samples and the numbers of the Usage screen (spec 5.10).
//
// Sources:
// - Plan pool: the utilization of each plan window, from rate_limit_event.
//   The mapper reads the typed `utilization` first and the untyped
//   `unifiedWindows` second (check C2), and the event log stores one
//   `rate_limit.sample` event for each window. platform/db/usage.ts reads
//   them back.
// - API pool and the budget of each agent: the `total_cost_usd` of each run,
//   in runs.cost_usd. The SDK calls it a client-side estimate (risk R8).
//
// The experimental usage call of the SDK is not used in V1. It needs a live
// `claude` process, check C2 saw an old copy for up to 2.5 minutes and a
// reduced answer 2 times, and check C3 (risk R1) has not shown that a setup
// token can read it. So the service has nothing to lose when it is gone.

import type { Config } from "../config"
import {
  latestWindowSamples,
  sumCostByAgent,
  type UsageSample,
} from "../db/usage"
import type { Db } from "../db/pool"
import type {
  ApiAgentBudget,
  ApiPlanWindow,
  UsageResponse,
} from "../http/api-types"
import type { Registry } from "../registry"

const weekMs = 7 * 24 * 60 * 60 * 1000

/** The window of the plan that the agent budgets follow (spec 5.10, C2). */
export const planBudgetWindow = "seven_day"

export type Period = { start: Date; end: Date }

/**
 * The 7-day period of a plan-pool budget, as [start, end). While the 7-day
 * window of the plan has its reset ahead, the period is that window, so an
 * agent budget starts again when the plan window does. With no such window,
 * it is the last 7 days.
 */
export function planPeriod(
  resetsAt: Date | null,
  now: Date
): Period & { aligned: boolean } {
  if (resetsAt !== null && resetsAt.getTime() > now.getTime()) {
    return {
      start: new Date(resetsAt.getTime() - weekMs),
      end: resetsAt,
      aligned: true,
    }
  }
  return { start: new Date(now.getTime() - weekMs), end: now, aligned: false }
}

/** The calendar month in UTC of `now`, as [start, end). */
export function monthPeriod(now: Date): Period {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  return {
    start: new Date(Date.UTC(year, month, 1)),
    end: new Date(Date.UTC(year, month + 1, 1)),
  }
}

function isExpired(sample: UsageSample, now: Date): boolean {
  return sample.resetsAt !== null && sample.resetsAt.getTime() <= now.getTime()
}

function toApiWindow(sample: UsageSample, now: Date): ApiPlanWindow {
  return {
    name: sample.window ?? "",
    utilization: sample.utilization,
    status: sample.status,
    resetsAt: sample.resetsAt?.toISOString() ?? null,
    sampledAt: sample.sampledAt.toISOString(),
    expired: isExpired(sample, now),
  }
}

export type UsageSettings = Pick<
  Config,
  "planCeiling" | "agentPlanUsdPerWeek" | "apiCreditMonthlyUsd"
>

/** The body of GET /api/usage. */
export async function readUsage(
  db: Db,
  registry: Pick<Registry, "agents">,
  settings: UsageSettings,
  now: Date
): Promise<UsageResponse> {
  const samples = await latestWindowSamples(db)
  const sevenDay = samples.find((s) => s.window === planBudgetWindow)
  const week = planPeriod(sevenDay?.resetsAt ?? null, now)
  const month = monthPeriod(now)
  const [planCost, apiCost] = await Promise.all([
    sumCostByAgent(db, { pool: "plan", from: week.start, to: week.end }),
    sumCostByAgent(db, { pool: "api", from: month.start, to: month.end }),
  ])

  const budgets = registry.agents().map((agent): ApiAgentBudget => {
    const shared = {
      agentId: agent.id,
      atBudget: agent.budget.atBudget,
      costIsEstimate: true as const,
    }
    if (agent.pool === "plan") {
      return {
        ...shared,
        pool: "plan",
        period: "week",
        limitUsd: agent.budget.usdPerWeek,
        spentUsd: planCost.get(agent.id) ?? 0,
        periodStart: week.start.toISOString(),
        periodEnd: week.end.toISOString(),
        periodFollowsPlan: week.aligned,
      }
    }
    return {
      ...shared,
      pool: "api",
      period: "month",
      limitUsd: agent.budget.usdPerMonth,
      spentUsd: apiCost.get(agent.id) ?? 0,
      periodStart: month.start.toISOString(),
      periodEnd: month.end.toISOString(),
      periodFollowsPlan: false,
    }
  })

  let apiSpent = 0
  for (const cost of apiCost.values()) apiSpent += cost
  let agentPlanSpent = 0
  for (const cost of planCost.values()) agentPlanSpent += cost

  return {
    plan: {
      windows: samples.map((sample) => toApiWindow(sample, now)),
      ceiling: settings.planCeiling,
      agentShare: {
        spentUsd: agentPlanSpent,
        capUsd: settings.agentPlanUsdPerWeek ?? null,
        costIsEstimate: true,
        periodStart: week.start.toISOString(),
        periodEnd: week.end.toISOString(),
        periodFollowsPlan: week.aligned,
      },
      source: "rate_limit_event",
    },
    api: {
      monthlyCreditUsd: settings.apiCreditMonthlyUsd,
      spentUsd: apiSpent,
      costIsEstimate: true,
      periodStart: month.start.toISOString(),
      periodEnd: month.end.toISOString(),
    },
    budgets,
  }
}
