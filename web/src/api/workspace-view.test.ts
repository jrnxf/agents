import { describe, expect, test } from "bun:test"

import { quotaOf, repositoryRows } from "./workspace-view"

import type { ThreadGroup } from "@jrnxf/tiller/chat/client"
import type { ApiPlanWindow, UsageResponse } from "@platform/http/api-types"

function usage(window: Partial<ApiPlanWindow> | null): UsageResponse {
  return {
    runsPerDay: [0, 0, 0, 0, 0, 0, 0],
    plan: {
      windows:
        window === null
          ? []
          : [
              {
                name: "seven_day",
                utilization: 0.41,
                status: "allowed",
                resetsAt: "2030-01-03T09:00:00.000Z",
                sampledAt: "2029-12-30T00:00:00.000Z",
                expired: false,
                ...window,
              },
            ],
      ceiling: 0.9,
      agentShare: {
        spentUsd: 0,
        capUsd: null,
        costIsEstimate: true,
        periodStart: "2029-12-27T00:00:00.000Z",
        periodEnd: "2030-01-03T00:00:00.000Z",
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

// Bug: the quota bar shows 0% with no hub (desktop shell issue 09, test 2).
describe("quotaOf", () => {
  test("no usage, no sample, an empty sample or an old sample give no quota", () => {
    expect(quotaOf(undefined)).toBeNull()
    expect(quotaOf(usage(null))).toBeNull()
    expect(quotaOf(usage({ utilization: null }))).toBeNull()
    expect(quotaOf(usage({ expired: true }))).toBeNull()
  })

  test("a current sample gives the percent of the week", () => {
    expect(quotaOf(usage({}))?.label).toBe("41% of week")
  })

  // Bug: the bar turns red at a fixed 90% while the safety stop of the plan
  // is elsewhere, so it shows no stop at the real one.
  test("the bar is red from the safety stop of the plan", () => {
    const at = (utilization: number, ceiling: number) => {
      const read = usage({ utilization })
      read.plan.ceiling = ceiling
      return quotaOf(read)?.atCeiling
    }
    expect(at(0.79, 0.8)).toBe(false)
    expect(at(0.8, 0.8)).toBe(true)
    expect(at(0.92, 0.95)).toBe(false)
  })
})

function group(
  place: ThreadGroup["place"],
  count: number,
  key = place.repository ?? place.folder ?? "",
): ThreadGroup {
  return { key, place, threads: [], count }
}

// Bug: a folder of the threads has no row, or a repository of the host shows
// two times.
describe("repositoryRows", () => {
  test("one row for each group, then the host repositories that no group has", () => {
    const rows = repositoryRows(
      [
        group({ repository: "acme/web", folder: "/home/user/web" }, 2),
        group({ folder: "/home/user/sketches" }, 1),
      ],
      { marks: ["acme/web", "acme/api"], waits: [], profiled: [], folders: [] },
    )
    expect(rows.map((row) => [row.label, row.repository, row.open])).toEqual([
      ["acme/web", "acme/web", 2],
      ["sketches", null, 1],
      ["acme/api", "acme/api", 0],
    ])
  })

  // Bug: the Repositories count leaves out a repository that only a waiting
  // profile or an approved profile names (desktop shell issue 22).
  test("a repository that only a waiting or an approved profile names gets a row", () => {
    const rows = repositoryRows([], {
      marks: [],
      waits: ["acme/api"],
      profiled: ["acme/site"],
      folders: [],
    })
    expect(rows.map((row) => row.repository)).toEqual(["acme/api", "acme/site"])
  })

  // Bug: a folder that "Add a repository" trusted shows no row, or a folder
  // of a thread shows a second row from the runner's list.
  test("the runner's folders that no thread names follow the groups", () => {
    const web = group({ repository: "acme/web", folder: "/home/user/web" }, 1)
    web.threads = [
      {
        summary: { place: { folder: "/home/user/web-2" } },
      } as unknown as ThreadGroup["threads"][number],
    ]
    const rows = repositoryRows([web], {
      marks: ["acme/api"],
      waits: [],
      profiled: [],
      folders: [
        { folder: "/home/user/web-2", repository: null },
        { folder: "/home/user/web", repository: "acme/web" },
        { folder: "/home/user/new-repo", repository: null },
        { folder: "/home/user/api", repository: "acme/api" },
      ],
    })
    expect(rows.map((row) => [row.label, row.repository, row.open])).toEqual([
      ["acme/web", "acme/web", 1],
      ["acme/api", "acme/api", 0],
      ["new-repo", null, 0],
    ])
  })
})
