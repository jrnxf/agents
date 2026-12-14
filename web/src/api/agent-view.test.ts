import { describe, expect, test } from "bun:test"

import {
  budgetCard,
  policyRows,
  storeRows,
  storeValue,
  triggerCard,
  triggerRows,
} from "./agent-view"

import type {
  ApiAgent,
  ApiAgentBudget,
  ApiRun,
  ApiSchedule,
} from "@platform/http/api-types"

const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).getTime()
const iso = (ms: number) => new Date(ms).toISOString()

// Friday 27 November 2026, 14:22.
const now = at(27, 14, 22)

const echo: ApiAgent = {
  kind: "agent",
  id: "echo",
  file: "agents/echo.ts",
  description: "An agent for the run tests.",
  model: "claude-haiku-5-5",
  models: ["claude-haiku-5-5"],
  efforts: ["low", "medium", "high", "xhigh", "max"],
  modelsByStrength: ["claude-haiku-5-5"],
  modelPick: false,
  triggers: [{ kind: "manual", input: { label: "Note name", required: true } }],
  tools: [
    {
      name: "demo.read_note",
      description: "Read a note.",
      effect: "read",
      output: "text",
    },
    {
      name: "demo.write_note",
      description: "Write a note.",
      effect: "write",
      output: "text",
    },
    {
      name: "mail.send",
      description: "Send mail.",
      effect: "write",
      output: "text",
    },
  ],
  policy: {
    "demo.read_note": "auto",
    "demo.write_note": "ask",
    "mail.send": "ask",
  },
  limits: { maxTurns: 4, maxMinutes: 60 },
  workspace: null,
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  diagram: {
    kind: "agent",
    id: "echo",
    nodes: {
      inputs: { id: "inputs", tag: "INPUTS", rows: [], kind: "plain" },
      agent: { id: "agent", tag: "AGENT · API", rows: [], kind: "accent" },
    },
  },
}

const daily: ApiAgent = {
  ...echo,
  id: "daily",
  triggers: [
    {
      kind: "schedule",
      cron: "0 7 * * *",
      timeZone: "Europe/Berlin",
      catchUp: "2h",
      catchUpMs: 7_200_000,
    },
    { kind: "manual", input: null },
  ],
}

function schedule(over: Partial<ApiSchedule> = {}): ApiSchedule {
  const next = { at: iso(at(28, 7)), key: "2026-11-28T07:00[Europe/Berlin]" }
  return {
    id: "daily-s0",
    agentId: "daily",
    cron: "0 7 * * *",
    timeZone: "Europe/Berlin",
    words: "At 07:00 (Europe/Berlin)",
    catchUp: "2h",
    catchUpMs: 7_200_000,
    paused: false,
    next: { ...next, skipped: false },
    nextRun: next,
    ...over,
  }
}

function apiRun(over: Partial<ApiRun> = {}): ApiRun {
  return {
    id: "run-1",
    agentId: "daily",
    number: 1,
    state: "succeeded",
    trigger: { kind: "schedule", detail: null },
    retryOf: null,
    continues: null,
    chain: "chain-1",
    input: null,
    title: "Daily",
    pool: "api",
    resultSentence: "Sent",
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
    costUsd: 0.1,
    tokens: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    createdAt: iso(at(27, 7, 0)),
    startedAt: iso(at(27, 7, 0)),
    endedAt: iso(at(27, 7, 4)),
    ...over,
  }
}

describe("triggerRows", () => {
  test("a schedule shows its cron in words, the cron line and the time zone", () => {
    const [row] = triggerRows(daily, [schedule()])
    expect(row?.kind).toBe("schedule")
    expect(row?.label).toBe("At 07:00 (Europe/Berlin)")
    expect(row?.detail).toContain("Cron 0 7 * * * in Europe/Berlin.")
    // With no entry of the service the row falls back to the cron line.
    expect(triggerRows(daily, [])[0]?.label).toBe("Cron 0 7 * * *")
    // Only the paused schedule says so.
    expect(row?.detail).not.toContain("paused")
    expect(
      triggerRows(daily, [schedule({ paused: true })])[0]?.detail,
    ).toContain("paused")
  })

  test("a webhook trigger maps to the event kind", () => {
    const [row] = triggerRows(
      {
        ...echo,
        triggers: [
          {
            kind: "webhook",
            source: null,
            signatureHeader: "x-sig",
            deliveryIdHeader: "x-id",
            checksInput: true,
            issueLabel: null,
          },
        ],
      },
      [],
    )
    expect(row?.kind).toBe("event")
  })
})

describe("triggerCard", () => {
  test("the next slot, the wait for it and the usual length of a run", () => {
    const card = triggerCard(daily, {
      schedules: [schedule()],
      runs: [apiRun()],
      live: [],
      nowMs: now,
    })
    expect(card.aside).toBe("2 triggers")
    expect(card.triggers.map((trigger) => trigger.kind)).toEqual([
      "schedule",
      "manual",
    ])
    expect(card.next).toBe("Tomorrow 07:00")
    expect(card.nextSub).toBe("in 16h 38m")
    expect(card.typical).toBe("about 4m")
  })

  test("one trigger gives its kind, and no finished run gives no length", () => {
    const card = triggerCard(echo, {
      schedules: [],
      runs: [],
      live: [],
      nowMs: now,
    })
    expect(card.aside).toBe("manual")
    expect(card.typical).toBe("No finished run yet")
  })
})

describe("policyRows", () => {
  test("the approval policy lists each tool with its rule", () => {
    expect(policyRows(echo).map(({ tool, rule }) => ({ tool, rule }))).toEqual([
      { tool: "demo.read_note", rule: "auto" },
      { tool: "demo.write_note", rule: "ask" },
      { tool: "mail.send", rule: "ask" },
    ])
  })

  test("a tool with no rule asks", () => {
    expect(policyRows({ ...echo, policy: {} })[0]?.rule).toBe("ask")
  })
})

describe("budgetCard", () => {
  const budget: ApiAgentBudget = {
    agentId: "echo",
    pool: "api",
    period: "month",
    limitUsd: 5,
    atBudget: "queue",
    spentUsd: 1.25,
    costIsEstimate: true,
    periodStart: "2026-11-01T00:00:00.000Z",
    periodEnd: "2026-12-01T00:00:00.000Z",
    periodFollowsPlan: false,
  }

  test("an API agent shows the share of its budget, and an agent with no usage shows none", () => {
    const card = budgetCard(echo, budget)
    expect(card.percent).toBe(25)
    expect(card.limit).toBe("$5.00 each month")
    expect(card.used).toContain("November")
    // No usage entry: no division by zero.
    const empty = budgetCard(echo, undefined)
    expect(empty.used).toBe("")
    expect(empty.percent).toBe(0)
  })

  test("a plan agent counts its week by the plan window, or by the last 7 days", () => {
    const plan: ApiAgent = {
      ...echo,
      pool: "plan",
      budget: { usdPerWeek: 12, atBudget: "ask" },
    }
    const week: ApiAgentBudget = {
      ...budget,
      pool: "plan",
      period: "week",
      limitUsd: 12,
      spentUsd: 3,
      periodFollowsPlan: true,
    }
    expect(budgetCard(plan, week).limit).toBe("$12.00 each week")
    expect(budgetCard(plan, week).used).toContain("plan window")
    expect(
      budgetCard(plan, { ...week, periodFollowsPlan: false }).used,
    ).toContain("last 7 days")
  })
})

describe("storeValue", () => {
  test("a long value shows its kind and its size", () => {
    const ids = Array.from({ length: 1284 }, (_, index) => `id-${index}`)
    expect(storeValue(ids)).toMatch(/^1,284 items, \d+ kB$/)
    const fields = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`key-${index}`, index]),
    )
    expect(storeValue(fields)).toMatch(/^30 fields, \d+ B$/)
    expect(storeValue("x".repeat(200))).toMatch(/^"x{40}…", 202 B$/)
  })
})

describe("storeRows", () => {
  test("a key that the agent wrote last warns, with the time or the day of the write", () => {
    const rows = storeRows(
      [
        {
          key: "last_sent_at",
          value: "x",
          updatedAt: iso(at(27, 7, 4)),
          writtenBy: "agent",
        },
        {
          key: "seen",
          value: [],
          updatedAt: iso(at(25, 6, 30)),
          writtenBy: "agent",
        },
        {
          key: "feeds",
          value: ["a"],
          updatedAt: iso(at(3, 9, 0)),
          writtenBy: "owner",
        },
        { key: "old", value: 1, updatedAt: iso(at(25, 8, 0)), writtenBy: null },
      ],
      now,
    )
    expect(rows.map((row) => row.agentNote)).toEqual([
      "The agent wrote this key at 07:04. Its next run can replace your value.",
      "The agent wrote this key on Wed 06:30. Its next run can replace your value.",
      null,
      null,
    ])
    expect(rows.map((row) => row.updated)).toEqual([
      "07:04",
      "Wed 06:30",
      "3 Nov 09:00",
      "Wed 08:00",
    ])
  })
})
