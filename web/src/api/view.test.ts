import { describe, expect, test } from "bun:test"

import type { ApiAgent, ApiPlaceholder, ApiRun } from "@platform/http/api-types"

import {
  averageCost,
  formatCost,
  runStatusOf,
  startedLabel,
  stripOf,
  toViewAgent,
  toViewRun,
} from "./view"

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
    input: "alpha",
    title: "Echo alpha",
    pool: "api",
    resultSentence: "Read the note alpha",
    foldLabel: null,
    failedStep: null,
    failureMessage: null,
    costUsd: 0.0231,
    tokens: { ...zeroTokens, inputTokens: 300, outputTokens: 50 },
    createdAt: "2026-11-27T14:20:00.000Z",
    startedAt: "2026-11-27T14:20:01.000Z",
    endedAt: "2026-11-27T14:21:13.000Z",
    ...over,
  }
}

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

describe("runStatusOf", () => {
  test("each API state has a status of the screens", () => {
    expect(runStatusOf("running")).toBe("running")
    expect(runStatusOf("waiting")).toBe("waiting")
    expect(runStatusOf("succeeded")).toBe("succeeded")
    expect(runStatusOf("failed")).toBe("failed")
    expect(runStatusOf("cancelled")).toBe("cancelled")
    expect(runStatusOf("queued")).toBe("scheduled")
  })
})

describe("formatCost", () => {
  test("two decimals from one cent, three below", () => {
    expect(formatCost(0)).toBe("$0.00")
    expect(formatCost(0.0231)).toBe("$0.02")
    expect(formatCost(1.5)).toBe("$1.50")
    expect(formatCost(0.0042)).toBe("$0.004")
  })
})

describe("toViewRun", () => {
  test("a finished run keeps its fields and formats the numbers", () => {
    const run = toViewRun(apiRun())
    expect(run.id).toBe("11111111-1111-4111-8111-111111111111")
    expect(run.agent).toBe("echo")
    expect(run.n).toBe(4)
    expect(run.status).toBe("succeeded")
    expect(run.summary).toBe("Read the note alpha")
    expect(run.title).toBe("Echo alpha")
    expect(run.trigger).toBe("Manual")
    expect(run.cost).toBe("$0.02")
    expect(run.secs).toBe(72)
    expect(run.dur).toBe("1m 12s")
    expect(run.tokens).toBe("350")
    expect(run.day).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(run.time).toMatch(/^\d{2}:\d{2}$/)
  })

  test("the day and time are in the local zone of the browser", () => {
    const created = new Date("2026-11-27T14:20:00.000Z")
    const pad = (n: number) => String(n).padStart(2, "0")
    const run = toViewRun(apiRun({ createdAt: created.toISOString() }))
    expect(run.time).toBe(
      `${pad(created.getHours())}:${pad(created.getMinutes())}`
    )
    expect(run.day).toBe(
      `${created.getFullYear()}-${pad(created.getMonth() + 1)}-${pad(created.getDate())}`
    )
  })

  test("a failed run gets its failed step and message", () => {
    const run = toViewRun(
      apiRun({
        state: "failed",
        resultSentence: null,
        failedStep: 3,
        failureMessage: "timed out",
      })
    )
    expect(run.status).toBe("failed")
    expect(run.summary).toBe("timed out")
    expect(run.fail).toEqual({ step: 3, tool: "", message: "timed out" })
  })

  test("a run with no result sentence falls back to its title", () => {
    const run = toViewRun(apiRun({ state: "running", resultSentence: null }))
    expect(run.summary).toBe("Echo alpha")
  })

  test("a run that has not started has no duration", () => {
    const run = toViewRun(
      apiRun({ state: "queued", startedAt: null, endedAt: null })
    )
    expect(run.status).toBe("scheduled")
    expect(run.dur).toBe("")
    expect(run.secs).toBe(0)
  })

  test("a running run counts its time up to now", () => {
    const run = toViewRun(
      apiRun({ state: "running", endedAt: null }),
      Date.parse("2026-11-27T14:20:31.000Z")
    )
    expect(run.secs).toBe(30)
  })

  test("the trigger kind becomes the word of the feed", () => {
    expect(
      toViewRun(apiRun({ trigger: { kind: "schedule", detail: null } })).trigger
    ).toBe("Schedule")
    expect(
      toViewRun(apiRun({ trigger: { kind: "webhook", detail: null } })).trigger
    ).toBe("Webhook")
    expect(
      toViewRun(apiRun({ trigger: { kind: "retry", detail: null } })).trigger
    ).toBe("Retry")
  })

  test("a fold label passes through", () => {
    expect(toViewRun(apiRun({ foldLabel: "digest sent" })).fold).toBe(
      "digest sent"
    )
    expect(toViewRun(apiRun()).fold).toBeUndefined()
  })
})

describe("toViewAgent", () => {
  test("an agent is set up and shows its pool, model and budget", () => {
    const agent = toViewAgent(echo)
    expect(agent.setup).toBe(true)
    expect(agent.id).toBe("echo")
    expect(agent.blurb).toBe("An agent for the run tests.")
    expect(agent.pool).toBe("api")
    expect(agent.model).toBe("claude-haiku-5-5")
    expect(agent.budget).toBe("$5.00 each month")
    expect(agent.atLimit).toMatch(/queue/i)
  })

  test("a plan agent has a weekly dollar budget", () => {
    const agent = toViewAgent({
      ...echo,
      pool: "plan",
      budget: { usdPerWeek: 12, atBudget: "ask" },
    })
    expect(agent.pool).toBe("plan")
    expect(agent.budget).toBe("$12.00 each week")
    expect(agent.atLimit).toMatch(/asks you/i)
  })

  test("the approval policy lists each tool with its rule", () => {
    const agent = toViewAgent(echo)
    expect(agent.policy).toEqual([
      { tool: "demo.read_note", rule: "auto", note: "Read only" },
      { tool: "demo.write_note", rule: "ask", note: "Writes" },
      { tool: "mail.send", rule: "ask", note: "Writes" },
    ])
  })

  test("tools group by server in the tools panel", () => {
    const agent = toViewAgent(echo)
    expect(agent.mcp).toEqual([
      { name: "demo", tools: 2, note: "read_note, write_note" },
      { name: "mail", tools: 1, note: "send" },
    ])
  })

  test("the manual trigger gives the label and the input", () => {
    const agent = toViewAgent(echo)
    expect(agent.trigger.kind).toBe("manual")
    expect(agent.trigger.label).toBe("Manual start")
    expect(agent.input.label).toBe("Note name")
    expect(agent.input.required).toBe(true)
  })

  test("a manual agent with no input has an optional field", () => {
    const agent = toViewAgent({
      ...echo,
      triggers: [{ kind: "manual", input: null }],
    })
    expect(agent.input.required).toBe(false)
  })

  test("a schedule trigger shows the cron line and the time zone", () => {
    const agent = toViewAgent({
      ...echo,
      triggers: [
        {
          kind: "schedule",
          cron: "0 7 * * *",
          timeZone: "Europe/Berlin",
          catchUp: "2h",
          catchUpMs: 7_200_000,
        },
      ],
    })
    expect(agent.trigger.kind).toBe("schedule")
    expect(agent.trigger.label).toBe("Schedule")
    expect(agent.trigger.detail).toContain("0 7 * * *")
    expect(agent.trigger.detail).toContain("Europe/Berlin")
  })

  test("a webhook trigger maps to the event kind", () => {
    const agent = toViewAgent({
      ...echo,
      triggers: [
        {
          kind: "webhook",
          signatureHeader: "x-sig",
          deliveryIdHeader: "x-id",
          checksInput: true,
        },
      ],
    })
    expect(agent.trigger.kind).toBe("event")
  })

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
    expect(agent.id).toBe("coding-agent")
    expect(agent.blurb).toBe("Writes code")
    expect(agent.file).toBe("agents/coding-agent.ts")
    expect(agent.policy).toEqual([])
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
  })

  test("no finished run gives a dash", () => {
    expect(averageCost([])).toBe("-")
    expect(averageCost([apiRun({ state: "running" })])).toBe("-")
  })
})

describe("startedLabel", () => {
  test("the time alone on this day, a weekday in the week, a date outside it", () => {
    expect(startedLabel("2026-11-27", "14:17", "2026-11-27")).toBe("14:17")
    expect(startedLabel("2026-11-26", "16:05", "2026-11-27")).toBe("Thu 16:05")
    expect(startedLabel("2026-11-21", "09:00", "2026-11-27")).toBe("Sat 09:00")
    expect(startedLabel("2026-11-20", "09:00", "2026-11-27")).toBe(
      "20 Nov 09:00"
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
