import { describe, expect, test } from "bun:test"

import type { TokenCounts } from "../runtime/events"
import {
  budgetOf,
  ceilingState,
  estimateCostUsd,
  fallbackPauseMs,
  inputPriceUsdPerMTok,
  isLongPrompt,
  liveDecision,
  nextRecheck,
  pauseUntil,
  startDecision,
  type BudgetReason,
  type BudgetView,
  type CeilingState,
} from "./rules"

const now = new Date("2026-11-28T12:00:00Z")
const hourMs = 60 * 60 * 1000
const dayMs = 24 * hourMs
const later = (ms: number) => new Date(now.getTime() + ms)

function tokens(counts: Partial<TokenCounts>): TokenCounts {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    thinkingTokens: 0,
    ...counts,
  }
}

describe("the input price of a model", () => {
  test.each([
    ["claude-haiku-5-5", 0.1],
    ["claude-sonnet-5-5", 2],
    ["claude-opus-5-5", 4],
    ["claude-opus-4-6", 5],
    ["claude-fable-5-2", 8],
    ["claude-haiku-4-5", 1],
    // A dated id takes the price of its family.
    ["claude-haiku-4-5-20251001", 1],
    // An unknown model takes the highest price, so the count errs high.
    ["claude-new-9", 10],
  ])("%s costs %d USD for each million input tokens", (model, price) => {
    expect(inputPriceUsdPerMTok(model)).toBe(price)
  })

  test("a longer id wins over a shorter id that it starts with", () => {
    expect(inputPriceUsdPerMTok("claude-opus-5-5")).toBe(4)
    expect(inputPriceUsdPerMTok("claude-opus-5")).toBe(5)
  })
})

describe("the long-prompt price", () => {
  const long = tokens({ inputTokens: 150_000 })
  const output = tokens({ outputTokens: 1_000_000 })

  test("a later step of a long call prices at the long rate", () => {
    // The later steps of a call carry no prompt tokens, so the caller passes
    // the class of the first step.
    expect(isLongPrompt("claude-haiku-5-5", long)).toBe(true)
    expect(isLongPrompt("claude-haiku-5-5", output)).toBe(false)
    expect(estimateCostUsd("claude-haiku-5-5", output, true)).toBeCloseTo(
      2.5,
      9
    )
    expect(estimateCostUsd("claude-haiku-5-5", output)).toBeCloseTo(0.5, 9)
  })
})

describe("the estimate of an open query", () => {
  test.each([
    ["input", tokens({ inputTokens: 1_000_000 }), 2],
    ["output at 5 times input", tokens({ outputTokens: 1_000_000 }), 10],
    ["cache reads at 0.1 times input", tokens({ cacheReadTokens: 1e6 }), 0.2],
    // The step usage does not split the cache writes, so each counts as a
    // 1-hour write, the dearer of the two.
    ["cache writes at 2 times input", tokens({ cacheCreationTokens: 1e6 }), 4],
    // Thinking is already inside the output tokens.
    ["thinking adds nothing", tokens({ thinkingTokens: 1_000_000 }), 0],
  ])("counts %s", (_label, counts, usd) => {
    expect(estimateCostUsd("claude-sonnet-5-5", counts)).toBeCloseTo(usd, 9)
  })
})

describe("the global ceiling", () => {
  const sample = (
    window: string,
    utilization: number | null,
    resetsAt: Date | null,
    sampledAt: Date = now
  ) => ({ window, utilization, resetsAt, sampledAt })

  test.each<[string, ReturnType<typeof sample>[], boolean]>([
    ["no sample", [], false],
    [
      "a window under the ceiling",
      [sample("seven_day", 0.89, later(dayMs))],
      false,
    ],
    ["a window at the ceiling", [sample("seven_day", 0.9, later(dayMs))], true],
    [
      "a window above the ceiling",
      [sample("seven_day", 0.95, later(dayMs))],
      true,
    ],
    [
      "a window with no value",
      [sample("seven_day", null, later(dayMs))],
      false,
    ],
    // The window reset since the sample, so its value is old.
    ["an expired window", [sample("seven_day", 0.95, now)], false],
    ["a window with no reset time", [sample("seven_day", 0.9, null)], true],
    [
      "any one of the windows",
      [
        sample("seven_day", 0.1, later(dayMs)),
        sample("five_hour", 0.95, later(hourMs)),
      ],
      true,
    ],
  ])("%s", (_label, samples, reached) => {
    expect(ceilingState(samples, 0.9, now).reached).toBe(reached)
  })

  test("a sample with no reset time expires after the length of its window", () => {
    // The ceiling stops the plan runs, so no newer sample comes. Without a
    // bound the runs would be held for ever.
    const old = (ms: number) => new Date(now.getTime() - ms)
    const seven = (sampledAt: Date) => [
      sample("seven_day", 0.95, null, sampledAt),
    ]
    const five = (sampledAt: Date) => [
      sample("five_hour", 0.95, null, sampledAt),
    ]
    expect(ceilingState(seven(old(6 * dayMs)), 0.9, now).reached).toBe(true)
    expect(ceilingState(seven(old(7 * dayMs)), 0.9, now).reached).toBe(false)
    expect(ceilingState(five(old(4 * hourMs)), 0.9, now).reached).toBe(true)
    expect(ceilingState(five(old(5 * hourMs)), 0.9, now).reached).toBe(false)
  })

  test("names the window, its value and its reset time", () => {
    const state = ceilingState(
      [
        sample("five_hour", 0.91, later(hourMs)),
        sample("seven_day", 0.9, later(dayMs)),
      ],
      0.9,
      now
    )
    // The window that frees up last holds the runs the longest.
    expect(state).toEqual({
      reached: true,
      window: "seven_day",
      utilization: 0.9,
      resetsAt: later(dayMs),
    })
  })
})

describe("the budget of an agent", () => {
  test("a plan-pool agent follows the 7-day window of the plan", () => {
    const resetsAt = later(2 * dayMs)
    expect(
      budgetOf(
        { pool: "plan", budget: { usdPerWeek: 5, atBudget: "ask" } },
        resetsAt,
        now
      )
    ).toEqual({
      pool: "plan",
      atBudget: "ask",
      limitUsd: 5,
      period: {
        start: new Date(resetsAt.getTime() - 7 * dayMs),
        end: resetsAt,
      },
    })
  })

  test("a plan-pool agent with no plan window counts the last 7 days", () => {
    const budget = budgetOf(
      { pool: "plan", budget: { usdPerWeek: 5, atBudget: "queue" } },
      null,
      now
    )
    expect(budget.period).toEqual({ start: later(-7 * dayMs), end: now })
  })

  test("an API-pool agent counts the calendar month", () => {
    expect(
      budgetOf(
        { pool: "api", budget: { usdPerMonth: 20, atBudget: "queue" } },
        later(dayMs),
        now
      )
    ).toEqual({
      pool: "api",
      atBudget: "queue",
      limitUsd: 20,
      period: {
        start: new Date("2026-11-01T00:00:00Z"),
        end: new Date("2026-12-01T00:00:00Z"),
      },
    })
  })
})

const clear: CeilingState = { reached: false }
const full: CeilingState = {
  reached: true,
  window: "seven_day",
  utilization: 0.9,
  resetsAt: later(dayMs),
}

function view(overrides: Partial<BudgetView>): BudgetView {
  return {
    pool: "plan",
    atBudget: "ask",
    spentUsd: 1,
    limitUsd: 5,
    ceiling: clear,
    poolCap: { spentUsd: 0, limitUsd: null },
    ...overrides,
  }
}

describe("the start of a run", () => {
  test.each<[string, Partial<BudgetView>, ReturnType<typeof startDecision>]>([
    ["under its budget", {}, { kind: "start" }],
    // Criterion 19.
    [
      "an API-pool queue agent at its budget",
      { pool: "api", atBudget: "queue", spentUsd: 5 },
      { kind: "hold", reason: "agent" },
    ],
    [
      "a plan-pool queue agent over its budget",
      { atBudget: "queue", spentUsd: 6 },
      { kind: "hold", reason: "agent" },
    ],
    [
      "an ask agent at its budget",
      { atBudget: "ask", spentUsd: 5 },
      { kind: "ask", reason: "agent" },
    ],
    // Criterion 21: the ceiling holds every plan-pool run, ask or queue.
    [
      "a plan-pool run at the ceiling",
      { ceiling: full },
      { kind: "hold", reason: "ceiling" },
    ],
    [
      "a plan-pool ask agent at its budget and at the ceiling",
      { spentUsd: 5, ceiling: full },
      { kind: "hold", reason: "ceiling" },
    ],
    [
      "an API-pool run at the ceiling",
      { pool: "api", ceiling: full },
      { kind: "start" },
    ],
    // The agent share of the plan: all plan-pool agents together.
    [
      "a plan-pool run below the agent share",
      { poolCap: { spentUsd: 9.99, limitUsd: 10 } },
      { kind: "start" },
    ],
    [
      "a plan-pool run at the agent share",
      { poolCap: { spentUsd: 10, limitUsd: 10 } },
      { kind: "hold", reason: "agent-share" },
    ],
    [
      "a plan-pool ask agent over the agent share",
      { atBudget: "ask", poolCap: { spentUsd: 12, limitUsd: 10 } },
      { kind: "hold", reason: "agent-share" },
    ],
    [
      "a plan-pool run with no agent share cap",
      { poolCap: { spentUsd: 1000, limitUsd: null } },
      { kind: "start" },
    ],
    [
      "the ceiling before the agent share",
      { ceiling: full, poolCap: { spentUsd: 10, limitUsd: 10 } },
      { kind: "hold", reason: "ceiling" },
    ],
    // The cap of the API credits.
    [
      "an API-pool run below the cap",
      { pool: "api", poolCap: { spentUsd: 99.99, limitUsd: 100 } },
      { kind: "start" },
    ],
    [
      "an API-pool run at exactly the cap",
      { pool: "api", poolCap: { spentUsd: 100, limitUsd: 100 } },
      { kind: "hold", reason: "api-cap" },
    ],
    [
      "an API-pool ask agent over the cap",
      {
        pool: "api",
        atBudget: "ask",
        poolCap: { spentUsd: 130, limitUsd: 100 },
      },
      { kind: "hold", reason: "api-cap" },
    ],
  ])("%s", (_label, overrides, decision) => {
    expect(startDecision(view(overrides))).toEqual(decision)
  })
})

describe("the next step of a live run", () => {
  const none = new Set<BudgetReason>()

  test.each<
    [
      string,
      Partial<BudgetView>,
      ReadonlySet<BudgetReason>,
      ReturnType<typeof liveDecision>,
    ]
  >([
    ["under its budget", {}, none, { kind: "go" }],
    // Criterion 20.
    [
      "a plan-pool ask agent at its budget",
      { spentUsd: 5 },
      none,
      { kind: "ask", reason: "agent" },
    ],
    [
      "an API-pool ask agent at its budget",
      { pool: "api", spentUsd: 5 },
      none,
      { kind: "ask", reason: "agent" },
    ],
    // `queue` holds new runs only.
    [
      "a queue agent at its budget",
      { atBudget: "queue", spentUsd: 5 },
      none,
      { kind: "go" },
    ],
    [
      "a plan-pool queue agent at the ceiling",
      { atBudget: "queue", ceiling: full },
      none,
      { kind: "ask", reason: "ceiling" },
    ],
    [
      "an API-pool run at the ceiling",
      { pool: "api", ceiling: full },
      none,
      { kind: "go" },
    ],
    // The owner let the run go on past its budget.
    [
      "an approved budget",
      { spentUsd: 9 },
      new Set(["agent"] as const),
      { kind: "go" },
    ],
    [
      "an approved budget at the ceiling",
      { spentUsd: 9, ceiling: full },
      new Set(["agent"] as const),
      { kind: "ask", reason: "ceiling" },
    ],
    [
      "an approved ceiling at the budget",
      { spentUsd: 9, ceiling: full },
      new Set(["ceiling"] as const),
      { kind: "ask", reason: "agent" },
    ],
    // The agent share and the API cap ask for `queue` agents too.
    [
      "a plan-pool queue agent at the agent share",
      {
        atBudget: "queue",
        poolCap: { spentUsd: 10, limitUsd: 10 },
      },
      none,
      { kind: "ask", reason: "agent-share" },
    ],
    [
      "a plan-pool run below the agent share",
      { poolCap: { spentUsd: 9, limitUsd: 10 } },
      none,
      { kind: "go" },
    ],
    [
      "an approved agent share",
      { poolCap: { spentUsd: 12, limitUsd: 10 } },
      new Set(["agent-share"] as const),
      { kind: "go" },
    ],
    [
      "an approved agent share at the budget of the agent",
      { spentUsd: 5, poolCap: { spentUsd: 12, limitUsd: 10 } },
      new Set(["agent-share"] as const),
      { kind: "ask", reason: "agent" },
    ],
    [
      "an API-pool run at the API cap",
      { pool: "api", poolCap: { spentUsd: 100, limitUsd: 100 } },
      none,
      { kind: "ask", reason: "api-cap" },
    ],
    [
      "an API-pool queue agent at the API cap",
      {
        pool: "api",
        atBudget: "queue",
        poolCap: { spentUsd: 100, limitUsd: 100 },
      },
      none,
      { kind: "ask", reason: "api-cap" },
    ],
    [
      "an approved API cap",
      { pool: "api", poolCap: { spentUsd: 120, limitUsd: 100 } },
      new Set(["api-cap"] as const),
      { kind: "go" },
    ],
    [
      "an approved API cap does not clear the agent share",
      { poolCap: { spentUsd: 12, limitUsd: 10 } },
      new Set(["api-cap"] as const),
      { kind: "ask", reason: "agent-share" },
    ],
    [
      "no cap set",
      { poolCap: { spentUsd: 500, limitUsd: null } },
      none,
      { kind: "go" },
    ],
  ])("%s", (_label, overrides, approved, decision) => {
    expect(liveDecision(view(overrides), approved)).toEqual(decision)
  })
})

describe("the pause after a rejection by the plan", () => {
  test.each<[string, number | null, Date]>([
    [
      "lasts to the reset time",
      later(3 * hourMs).getTime() / 1000,
      later(3 * hourMs),
    ],
    ["with no reset time, lasts the fallback", null, later(fallbackPauseMs)],
    // A reset time that is past cannot be the limit that stopped the run.
    [
      "with a past reset time, lasts the fallback",
      later(-hourMs).getTime() / 1000,
      later(fallbackPauseMs),
    ],
  ])("%s", (_label, resetsAt, until) => {
    expect(pauseUntil(resetsAt, now)).toEqual(until)
  })
})

describe("the next check of the held runs", () => {
  test.each<[string, (Date | null)[], Date]>([
    ["with no time, comes in one hour", [], later(hourMs)],
    [
      "comes at the earliest time",
      [later(30 * 60_000), later(20 * 60_000), null],
      later(20 * 60_000),
    ],
    // A period that never ends (the last 7 days) frees up as runs age out.
    ["comes in one hour at most", [later(dayMs)], later(hourMs)],
    ["comes in one minute at least", [later(-hourMs), now], later(60_000)],
  ])("%s", (_label, times, at) => {
    expect(nextRecheck(times, now)).toEqual(at)
  })
})
