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

import {
  latestWindowSamples,
  runsPerDay,
  sumCostByAgent,
  type UsageSample,
} from "../db/usage"
import { noLiveSpend, type LiveSpend } from "./rules"

import type { Config } from "../config"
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
 * agent budget starts again when the plan window does. When the reset has
 * passed and no newer sample came, the window rolls forward by whole weeks,
 * so the old spend does not count (`aligned` is false then). With no known
 * window, it is the last 7 days.
 */
export function planPeriod(
  resetsAt: Date | null,
  now: Date,
): Period & { aligned: boolean } {
  if (resetsAt === null) {
    return { start: new Date(now.getTime() - weekMs), end: now, aligned: false }
  }
  const missed = Math.max(
    0,
    Math.floor((now.getTime() - resetsAt.getTime()) / weekMs) + 1,
  )
  const end = new Date(resetsAt.getTime() + missed * weekMs)
  // Aligned only while the reset of the sample is ahead. A rolled window
  // follows the schedule of the plan, but no current sample says so.
  return {
    start: new Date(end.getTime() - weekMs),
    end,
    aligned: resetsAt.getTime() > now.getTime(),
  }
}

const windowLengthMs: Record<string, number> = {
  five_hour: 5 * 60 * 60 * 1000,
}

/**
 * When a sample stops counting. The reset time of the window, or, when the
 * sample named none, the length of the window after the sample. Without
 * that bound a sample at the ceiling with no reset time would hold the plan
 * runs for ever, as a held run sends no newer sample.
 */
export function sampleExpiresAt(sample: {
  window: string | null
  resetsAt: Date | null
  sampledAt: Date
}): Date {
  if (sample.resetsAt !== null) return sample.resetsAt
  const length = windowLengthMs[sample.window ?? ""] ?? weekMs
  return new Date(sample.sampledAt.getTime() + length)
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
  return sampleExpiresAt(sample).getTime() <= now.getTime()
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
  now: Date,
  live: LiveSpend = noLiveSpend,
): Promise<UsageResponse> {
  // The plan windows come from plan-pool runs only, as in the enforcer.
  const samples = await latestWindowSamples(db, { pool: "plan" })
  const sevenDay = samples.find((s) => s.window === planBudgetWindow)
  const week = planPeriod(sevenDay?.resetsAt ?? null, now)
  const month = monthPeriod(now)
  // The live spend is read before the stored sums, as in the enforcer. A
  // record that is written between the two reads then counts twice for a
  // moment, and is never missed.
  const agentLive = new Map(
    registry.agents().map((agent) => [agent.id, live.agent(agent.id)]),
  )
  const apiLive = live.pool("api")
  const planLive = live.pool("plan")
  const [planCost, apiCost, daily] = await Promise.all([
    sumCostByAgent(db, { pool: "plan", since: week.start }),
    sumCostByAgent(db, { pool: "api", since: month.start }),
    runsPerDay(db, week),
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
        spentUsd:
          (planCost.get(agent.id) ?? 0) + (agentLive.get(agent.id) ?? 0),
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
      spentUsd: (apiCost.get(agent.id) ?? 0) + (agentLive.get(agent.id) ?? 0),
      periodStart: month.start.toISOString(),
      periodEnd: month.end.toISOString(),
      periodFollowsPlan: false,
    }
  })

  // The same sums as the enforcer: the stored runs and the live streams.
  let apiSpent = apiLive
  for (const cost of apiCost.values()) apiSpent += cost
  let agentPlanSpent = planLive
  for (const cost of planCost.values()) agentPlanSpent += cost

  return {
    runsPerDay: daily,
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
