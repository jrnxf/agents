import { describe, expect, test } from "bun:test"

import {
  averageCost,
  formatCost,
  liveDur,
  startedLabel,
  stripOf,
  toViewAgent,
  toViewRun,
  resultLink,
} from "./view"

import type { ApiPlaceholder, ApiRun } from "@platform/http/api-types"

const zeroTokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

function apiRun(over: Partial<ApiRun> = {}): ApiRun {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    agentId: "echo",
    number: 4,
    state: "succeeded",
    trigger: { kind: "manual", detail: null },
    retryOf: null,
    continues: null,
    chain: "chain-1",
    input: "alpha",
    title: "Echo alpha",
    pool: "api",
    resultSentence: "Read the note alpha",
    label: null,
    model: null,
    effort: null,
    maxUsd: null,
    resultLevel: null,
    resultUrl: null,
    pullRequest: null,
    handoff: null,
    handoffFrom: null,
    modelPick: null,
    workspace: null,
    attachments: [],
    failedStep: null,
    failureMessage: null,
    failureKind: null,
    failureDetail: null,
    failureCause: null,
    hold: null,
    costUsd: 0.0231,
    tokens: { ...zeroTokens, inputTokens: 300, outputTokens: 50 },
    createdAt: "2026-11-27T14:20:00.000Z",
    startedAt: "2026-11-27T14:20:01.000Z",
    endedAt: "2026-11-27T14:21:13.000Z",
    ...over,
  }
}

describe("liveDur", () => {
  test("counts from the start to the time given", () => {
    expect(liveDur(1_000, 73_400)).toBe("1m 12s")
    expect(liveDur(5_000, 1_000)).toBe("0s")
  })
})

describe("toViewRun", () => {
  test("only a run that has not ended is live", () => {
    expect(toViewRun(apiRun()).liveSince).toBeNull()
    const live = toViewRun(
      apiRun({
        state: "running",
        endedAt: null,
        startedAt: "2026-11-27T10:00:00.000Z",
      }),
    )
    expect(live.liveSince).toBe(Date.parse("2026-11-27T10:00:00.000Z"))
    expect(
      toViewRun(apiRun({ state: "queued", startedAt: null, endedAt: null }))
        .liveSince,
    ).toBeNull()
  })

  test("the day and time are in the local zone of the browser", () => {
    // 14:20 UTC is 03:20 on the next day in Auckland (UTC+13 in November).
    // The zone is fixed, so a machine in UTC fails a code that skips it.
    const before = process.env.TZ
    process.env.TZ = "Pacific/Auckland"
    try {
      const run = toViewRun(apiRun({ createdAt: "2026-11-27T14:20:00.000Z" }))
      expect(run.day).toBe("2026-11-28")
      expect(run.time).toBe("03:20")
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })

  test("a failed run gets its failed step and message", () => {
    const run = toViewRun(
      apiRun({
        state: "failed",
        resultSentence: null,
        failedStep: 3,
        failureMessage: "timed out",
      }),
    )
    expect(run.status).toBe("failed")
    expect(run.summary).toBe("timed out")
    expect(run.fail).toEqual({ step: 3, message: "timed out", kind: null })
    // A run that failed before step 1 has no failed step.
    const early = toViewRun(
      apiRun({ state: "failed", failedStep: null, failureMessage: "no key" }),
    )
    expect(early.fail).toEqual({ step: null, message: "no key", kind: null })
  })

  test("a running run counts its time up to now", () => {
    const run = toViewRun(
      apiRun({ state: "running", endedAt: null }),
      Date.parse("2026-11-27T14:20:31.000Z"),
    )
    expect(run.secs).toBe(30)
    // A run that has not started has no duration.
    const queued = toViewRun(
      apiRun({ state: "queued", startedAt: null, endedAt: null }),
    )
    expect(queued.status).toBe("scheduled")
    expect(queued.dur).toBe("")
    expect(queued.secs).toBe(0)
  })
})

describe("toViewAgent", () => {
  test("a placeholder is not set up", () => {
    const placeholder: ApiPlaceholder = {
      kind: "placeholder",
      file: "agents/coding-agent.ts",
      id: "coding-agent",
      description: "Writes code",
      order: 4,
    }
    const agent = toViewAgent(placeholder)
    expect(agent.setup).toBe(false)
  })
})

describe("averageCost", () => {
  test("the mean of the finished runs, formatted", () => {
    const runs = [
      apiRun({ costUsd: 0.02 }),
      apiRun({ costUsd: 0.04 }),
      apiRun({ state: "running", costUsd: 9 }),
    ]
    expect(averageCost(runs)).toBe("$0.03")
    // No finished run gives a dash.
    expect(averageCost([])).toBe("-")
    expect(averageCost([apiRun({ state: "running" })])).toBe("-")
  })
})

describe("formatCost", () => {
  // Bug: a spend under half a tenth of a cent showed as "$0.000", which
  // reads as no spend beside a real "$0.00".
  test("a tiny spend is not drawn as zero", () => {
    expect(formatCost(0.0002)).toBe("<$0.001")
    expect(formatCost(0.004)).toBe("$0.004")
    expect(formatCost(0)).toBe("$0.00")
  })
})

describe("startedLabel", () => {
  test("the time alone on this day, a weekday in the week, a date outside it", () => {
    expect(startedLabel("2026-11-27", "14:17", "2026-11-27")).toBe("14:17")
    expect(startedLabel("2026-11-26", "16:05", "2026-11-27")).toBe("Thu 16:05")
    expect(startedLabel("2026-11-21", "09:00", "2026-11-27")).toBe("Sat 09:00")
    expect(startedLabel("2026-11-20", "09:00", "2026-11-27")).toBe(
      "20 Nov 09:00",
    )
    expect(startedLabel("2026-11-28", "07:00", "2026-11-27")).toBe("Sat 07:00")
  })
})

describe("stripOf", () => {
  test("the newest runs of one agent, oldest first, with no queued run", () => {
    const runs = [
      toViewRun(apiRun({ number: 1 })),
      toViewRun(apiRun({ number: 2, state: "failed" })),
      toViewRun(apiRun({ number: 3, state: "cancelled" })),
      toViewRun(apiRun({ number: 4, state: "queued", startedAt: null })),
      toViewRun(apiRun({ number: 9, agentId: "other" })),
    ]
    expect(stripOf("echo", runs)).toEqual(["ok", "fail", "cancel"])
    expect(stripOf("echo", runs, 2)).toEqual(["fail", "cancel"])
  })
})

// The bug: a result link that is no pull request shows as "PR #undefined",
// or a link to another page of a pull request loses its number.
describe("resultLink", () => {
  test("names the number of a pull request, and any other link plainly", () => {
    expect(resultLink(null)).toBeNull()
    expect(resultLink("https://github.com/example/harbor/pull/18")).toEqual({
      url: "https://github.com/example/harbor/pull/18",
      chip: "PR #18",
      open: "Open PR #18",
    })
    expect(
      resultLink("https://github.com/example/harbor/pull/18/files")?.chip,
    ).toBe("PR #18")
    for (const url of [
      "https://github.com/example/harbor/pulls",
      "https://github.com/example/harbor/pull/18abc",
      "https://example.com/github.com/a/b/pull/18",
    ]) {
      expect(resultLink(url)).toEqual({ url, chip: "Link", open: "Open link" })
    }
  })
})
