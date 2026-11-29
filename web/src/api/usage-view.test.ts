import { describe, expect, test } from "bun:test"
import type { UsageResponse } from "@platform/http/api-types"

import { ringOf } from "./usage-view"

function usage(
  capUsd: number | null,
  spentUsd: number,
  utilization: number | null
): UsageResponse {
  return {
    plan: {
      windows:
        utilization === null
          ? []
          : [
              {
                name: "seven_day",
                utilization,
                status: "allowed",
                resetsAt: "2030-01-01T00:00:00.000Z",
                sampledAt: "2029-12-30T00:00:00.000Z",
                expired: false,
              },
            ],
      ceiling: 0.9,
      agentShare: {
        spentUsd,
        capUsd,
        costIsEstimate: true,
        periodStart: "2029-12-25T00:00:00.000Z",
        periodEnd: "2030-01-01T00:00:00.000Z",
        periodFollowsPlan: true,
      },
      source: "rate_limit_event",
    },
    api: {
      monthlyCreditUsd: 100,
      spentUsd: 0,
      costIsEstimate: true,
      periodStart: "2029-12-01T00:00:00.000Z",
      periodEnd: "2030-01-01T00:00:00.000Z",
    },
    budgets: [],
  }
}

describe("ringOf", () => {
  test("a cap makes the ring the agent dollars against it", () => {
    expect(ringOf(usage(20, 5, 0.5))).toEqual({
      source: "agents",
      percent: 25,
    })
  })

  test("with no cap the ring is the account week against the safety stop", () => {
    expect(ringOf(usage(null, 5, 0.45))).toEqual({
      source: "account",
      percent: 50,
    })
  })

  test("with no cap and no sample the ring has no value", () => {
    expect(ringOf(usage(null, 5, null))).toEqual({
      source: "none",
      percent: null,
    })
  })

  // Bug it guards: a stale week sample, or a cap of zero, showing a number
  // that no longer holds (usage.spec "no cap, ring against the safety stop").
  test("an expired sample gives no ring, and a cap of zero uses the account week", () => {
    const stale = usage(null, 5, 0.45)
    stale.plan.windows[0]!.expired = true
    expect(ringOf(stale)).toEqual({ source: "none", percent: null })
    expect(ringOf(usage(0, 5, 0.45))).toEqual({
      source: "account",
      percent: 50,
    })
  })
})
