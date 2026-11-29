import { describe, expect, test } from "bun:test"
import type {
  ApiAgent,
  ApiAgentBudget,
  ApiPlaceholder,
  ApiRun,
  ApiSchedule,
} from "@platform/http/api-types"

import {
  budgetCard,
  orderWord,
  policyRows,
  sentence,
  storeRows,
  storeValue,
  toolServers,
  triggerCard,
  triggerRows,
} from "./agent-view"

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
  triggers: [{ kind: "manual", input: { label: "Note name", required: true } }],
  tools: [
    { name: "demo.read_note", description: "Read a note.", effect: "read" },
    { name: "demo.write_note", description: "Write a note.", effect: "write" },
    { name: "mail.send", description: "Send mail.", effect: "write" },
  ],
  policy: {
    "demo.read_note": "auto",
    "demo.write_note": "ask",
    "mail.send": "ask",
  },
  limits: { maxTurns: 4 },
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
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
    input: null,
    title: "Daily",
    pool: "api",
    resultSentence: "Sent",
    foldLabel: null,
    failedStep: null,
    failureMessage: null,
    failureKind: null,
    failureDetail: null,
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
  test("the manual trigger names its input", () => {
    expect(triggerRows(echo, [])).toEqual([
      {
        key: "manual-0",
        kind: "manual",
        label: "Manual start",
        detail: 'You start it with the input "Note name".',
      },
    ])
  })

  test("an optional input and no input have their own words", () => {
    const optional = triggerRows(
      {
        ...echo,
        triggers: [
          { kind: "manual", input: { label: "Plan", required: false } },
        ],
      },
      []
    )
    expect(optional[0]?.detail).toBe(
      'You start it with the input "Plan", which is optional.'
    )
    const none = triggerRows(
      { ...echo, triggers: [{ kind: "manual", input: null }] },
      []
    )
    expect(none[0]?.detail).toBe("You start it. It takes no input.")
  })

  test("a schedule shows its cron in words, the cron line and the time zone", () => {
    const [row] = triggerRows(daily, [schedule()])
    expect(row?.kind).toBe("schedule")
    expect(row?.label).toBe("At 07:00 (Europe/Berlin)")
    expect(row?.detail).toContain("Cron 0 7 * * * in Europe/Berlin.")
    expect(row?.detail).toContain("up to 2h late")
  })

  test("a schedule with no entry of the service falls back to its cron line", () => {
    const [row] = triggerRows(daily, [])
    expect(row?.label).toBe("Cron 0 7 * * *")
  })

  test("a paused schedule says so", () => {
    const [row] = triggerRows(daily, [schedule({ paused: true })])
    expect(row?.detail).toContain("The schedule is paused.")
  })

  test("a webhook trigger maps to the event kind", () => {
    const [row] = triggerRows(
      {
        ...echo,
        triggers: [
          {
            kind: "webhook",
            signatureHeader: "x-sig",
            deliveryIdHeader: "x-id",
            checksInput: true,
          },
        ],
      },
      []
    )
    expect(row?.kind).toBe("event")
    expect(row?.label).toBe("Webhook")
    expect(row?.detail).toContain("signed delivery")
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
    expect(card.typical).toBe("about 4 min")
  })

  test("one trigger gives its kind, and no finished run gives no length", () => {
    const card = triggerCard(echo, {
      schedules: [],
      runs: [],
      live: [],
      nowMs: now,
    })
    expect(card.aside).toBe("manual")
    expect(card.next).toBe("When you start it")
    expect(card.nextSub).toBe("no run yet")
    expect(card.typical).toBe("No finished run yet")
  })
})

describe("policyRows", () => {
  test("the approval policy lists each tool with its rule", () => {
    expect(policyRows(echo)).toEqual([
      {
        tool: "demo.read_note",
        rule: "auto",
        effect: "Read only",
        description: "Read a note.",
      },
      {
        tool: "demo.write_note",
        rule: "ask",
        effect: "Writes",
        description: "Write a note.",
      },
      {
        tool: "mail.send",
        rule: "ask",
        effect: "Writes",
        description: "Send mail.",
      },
    ])
  })

  test("a tool with no rule asks", () => {
    expect(policyRows({ ...echo, policy: {} })[0]?.rule).toBe("ask")
  })
})

describe("toolServers", () => {
  test("tools group by server in the tools panel", () => {
    expect(toolServers(echo)).toEqual([
      { name: "demo", tools: 2, note: "read_note, write_note" },
      { name: "mail", tools: 1, note: "send" },
    ])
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

  test("an API agent shows the month and its share of the budget", () => {
    const card = budgetCard(echo, budget)
    expect(card.aside).toBe("API credits")
    expect(card.title).toBe("claude-haiku-5-5 on monthly API credits")
    expect(card.used).toBe("$1.25 in November, estimate")
    expect(card.limit).toBe("$5.00 each month")
    expect(card.percent).toBe(25)
    expect(card.atBudget).toMatch(/queue/i)
    expect(card.maxTurns).toBe(4)
  })

  test("a plan agent has a weekly dollar budget", () => {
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
    const card = budgetCard(plan, week)
    expect(card.aside).toBe("plan limits")
    expect(card.title).toBe("claude-haiku-5-5 on Claude Max plan limits")
    expect(card.used).toBe("$3.00 in this plan window, estimate")
    expect(card.limit).toBe("$12.00 each week")
    expect(card.atBudget).toMatch(/asks you/i)
    expect(budgetCard(plan, { ...week, periodFollowsPlan: false }).used).toBe(
      "$3.00 in the last 7 days, estimate"
    )
  })

  test("with no usage entry the used amount is empty", () => {
    const card = budgetCard(echo, undefined)
    expect(card.used).toBe("")
    expect(card.percent).toBe(0)
  })
})

describe("orderWord and sentence", () => {
  const placeholder: ApiPlaceholder = {
    kind: "placeholder",
    file: "agents/coding-agent.ts",
    id: "coding-agent",
    description: "Writes code",
    order: 4,
  }

  test("the place in the build order, in words", () => {
    expect(orderWord(placeholder)).toBe("fourth")
    expect(orderWord({ ...placeholder, order: 1 })).toBe("first")
    expect(orderWord({ ...placeholder, order: 12 })).toBe("number 12")
  })

  test("a sentence ends with one full stop", () => {
    expect(sentence("Writes code")).toBe("Writes code.")
    expect(sentence("Writes code.")).toBe("Writes code.")
    expect(sentence("")).toBe("")
  })
})

describe("storeValue", () => {
  test("a short value shows as its JSON", () => {
    expect(storeValue("evt_9f31c2")).toBe('"evt_9f31c2"')
    expect(storeValue(42)).toBe("42")
    expect(storeValue(null)).toBe("null")
    expect(storeValue({ a: 1 })).toBe('{"a":1}')
    expect(storeValue(["a", "b"])).toBe('["a","b"]')
  })

  test("a long value shows its kind and its size", () => {
    const ids = Array.from({ length: 1284 }, (_, index) => `id-${index}`)
    expect(storeValue(ids)).toMatch(/^1,284 items, \d+ kB$/)
    const fields = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`key-${index}`, index])
    )
    expect(storeValue(fields)).toMatch(/^30 fields, \d+ B$/)
    expect(storeValue("x".repeat(200))).toMatch(/^"x{40}…", 202 B$/)
  })
})

describe("storeRows", () => {
  test("each key has its value and the time of its last write", () => {
    const rows = storeRows(
      [
        {
          key: "last_sent_at",
          value: "x",
          updatedAt: iso(at(27, 7, 4)),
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
      now
    )
    expect(rows).toEqual([
      {
        key: "last_sent_at",
        value: '"x"',
        updated: "07:04",
        raw: "x",
        updatedAt: iso(at(27, 7, 4)),
        agentNote:
          "The agent wrote this key at 07:04. Its next run can replace your value.",
      },
      {
        key: "feeds",
        value: '["a"]',
        updated: "3 Nov 09:00",
        raw: ["a"],
        updatedAt: iso(at(3, 9, 0)),
        agentNote: null,
      },
      {
        key: "old",
        value: "1",
        updated: "Wed 08:00",
        raw: 1,
        updatedAt: iso(at(25, 8, 0)),
        agentNote: null,
      },
    ])
  })

  test("a key the agent wrote on an earlier day names the day", () => {
    const [row] = storeRows(
      [
        {
          key: "seen",
          value: [],
          updatedAt: iso(at(25, 6, 30)),
          writtenBy: "agent",
        },
      ],
      now
    )
    expect(row?.agentNote).toBe(
      "The agent wrote this key on Wed 06:30. Its next run can replace your value."
    )
  })
})
