import { describe, expect, test } from "bun:test"
import type {
  ApiAgent,
  ApiLiveRun,
  ApiPlaceholder,
  ApiRun,
  ApiSchedule,
} from "@platform/http/api-types"

import {
  aboutDuration,
  averageSeconds,
  homeAgentRow,
  inWords,
  nowListOrder,
  newestRuns,
  nowLabel,
  slotLabel,
  stripNote,
  upcomingRows,
} from "./home-view"

// The labels are in the zone of the browser, so the tests build each time
// from local fields. They pass in every zone.
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).getTime()
const iso = (ms: number) => new Date(ms).toISOString()

// Friday 27 November 2026, 14:22.
const now = at(27, 14, 22)

const zeroTokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

function apiRun(over: Partial<ApiRun> = {}): ApiRun {
  return {
    id: `run-${over.number ?? 1}`,
    agentId: "echo",
    number: 1,
    state: "succeeded",
    trigger: { kind: "manual", detail: null },
    retryOf: null,
    input: null,
    title: "Echo",
    pool: "api",
    resultSentence: "Read the note",
    foldLabel: null,
    failedStep: null,
    failureMessage: null,
    failureKind: null,
    failureDetail: null,
    costUsd: 0.1,
    tokens: zeroTokens,
    createdAt: iso(at(27, 14, 0)),
    startedAt: iso(at(27, 14, 0)),
    endedAt: iso(at(27, 14, 4)),
    ...over,
  }
}

function agent(over: Partial<ApiAgent> = {}): ApiAgent {
  return {
    kind: "agent",
    id: "echo",
    file: "agents/echo.ts",
    description: "An agent for the tests.",
    model: "claude-haiku-5-5",
    triggers: [{ kind: "manual", input: null }],
    tools: [],
    policy: {},
    limits: { maxTurns: 4 },
    pool: "api",
    budget: { usdPerMonth: 5, atBudget: "queue" },
    ...over,
  } as ApiAgent
}

function schedule(over: Partial<ApiSchedule> = {}): ApiSchedule {
  const slot = { at: iso(at(28, 7)), key: "2026-11-28T07:00[Etc/UTC]" }
  return {
    id: "echo-s0",
    agentId: "echo",
    cron: "0 7 * * *",
    timeZone: "Etc/UTC",
    words: "At 07:00 (Etc/UTC)",
    catchUp: "1h",
    catchUpMs: 3_600_000,
    paused: false,
    next: { ...slot, skipped: false },
    nextRun: slot,
    ...over,
  }
}

function liveRun(over: Partial<ApiLiveRun> = {}): ApiLiveRun {
  return {
    id: "live-1",
    agentId: "echo",
    number: 9,
    title: "Echo",
    state: "running",
    step: 2,
    startedAt: iso(at(27, 14, 20)),
    createdAt: iso(at(27, 14, 19)),
    ...over,
  }
}

const none = { schedules: [], runs: [], live: [], nowMs: now }

describe("the labels of a time", () => {
  test("the clock line has the day and the time", () => {
    expect(nowLabel(new Date(now))).toBe("Fri 27 Nov, 14:22")
  })

  test("a slot names today, tomorrow, a weekday or a date", () => {
    expect(slotLabel(at(27, 18), now)).toBe("Today 18:00")
    expect(slotLabel(at(28, 7), now)).toBe("Tomorrow 07:00")
    expect(slotLabel(at(30, 7), now)).toBe("Mon 07:00")
    expect(slotLabel(new Date(2026, 11, 12, 7).getTime(), now)).toBe(
      "12 Dec 07:00"
    )
  })

  test("the wait counts days, hours and minutes", () => {
    expect(inWords(at(28, 7), now)).toBe("in 16h 38m")
    expect(inWords(at(27, 15), now)).toBe("in 38m")
    expect(inWords(at(29, 17, 22), now)).toBe("in 2d 3h")
    expect(inWords(now + 20_000, now)).toBe("in under 1m")
    expect(inWords(now - 60_000, now)).toBe("in under 1m")
  })

  test("a typical length is in round words", () => {
    expect(aboutDuration(8.4)).toBe("about 8 s")
    expect(aboutDuration(252)).toBe("about 4 min")
  })
})

describe("averageSeconds", () => {
  test("only finished runs with a start and an end count", () => {
    const runs = [
      apiRun({ number: 3 }),
      apiRun({
        number: 2,
        startedAt: iso(at(27, 13, 0)),
        endedAt: iso(at(27, 13, 2)),
      }),
      apiRun({ number: 1, state: "running", endedAt: null }),
    ]
    expect(averageSeconds(runs)).toBe(180)
    expect(averageSeconds([])).toBeNull()
  })
})

describe("stripNote", () => {
  test("it counts each state that the strip has", () => {
    expect(stripNote(["ok", "ok", "fail", "ok", "cancel"])).toBe(
      "3 passed, 1 failed, 1 cancelled"
    )
    expect(stripNote(["wait"])).toBe("1 waiting")
    expect(stripNote([])).toBe("")
  })
})

describe("homeAgentRow", () => {
  test("a schedule gives the trigger in words and the next slot", () => {
    const row = homeAgentRow(
      agent({
        triggers: [
          {
            kind: "schedule",
            cron: "0 7 * * *",
            timeZone: "Etc/UTC",
            catchUp: "1h",
            catchUpMs: 3_600_000,
          },
          { kind: "manual", input: null },
        ],
      }),
      { ...none, schedules: [schedule()], runs: [apiRun()] }
    )
    expect(row.trigger).toEqual({
      kind: "schedule",
      label: "At 07:00 (Etc/UTC)",
    })
    expect(row.next).toBe("Tomorrow 07:00")
    expect(row.nextSub).toBe("in 16h 38m")
    expect(row.sub).toBe("claude-haiku-5-5 on API credits, about 4 min")
    expect(row.strip).toEqual(["ok"])
    expect(row.stripNote).toBe("1 passed")
    expect(row.avgCost).toBe("$0.10")
  })

  test("the soonest slot of several schedules is the next run", () => {
    const later = { at: iso(at(29, 7)), key: "later" }
    const row = homeAgentRow(agent(), {
      ...none,
      schedules: [
        schedule({ id: "echo-s0", nextRun: later }),
        schedule({ id: "echo-s1", words: "At 18:00 (Etc/UTC)" }),
        schedule({ id: "other-s0", agentId: "other" }),
      ],
    })
    expect(row.trigger.label).toBe("At 07:00 (Etc/UTC) and 1 more")
    expect(row.next).toBe("Tomorrow 07:00")
  })

  test("a paused schedule has no next run", () => {
    const row = homeAgentRow(agent(), {
      ...none,
      schedules: [schedule({ paused: true, nextRun: null })],
    })
    expect(row.next).toBe("Paused")
    expect(row.nextSub).toBe("no run yet")
  })

  test("a live run takes the place of the next run", () => {
    const running = homeAgentRow(agent(), {
      ...none,
      schedules: [schedule()],
      live: [
        liveRun({ id: "w", number: 8, state: "waiting" }),
        liveRun(),
        liveRun({ id: "x", agentId: "other" }),
      ],
    })
    expect(running.live?.id).toBe("live-1")
    expect(running.next).toBe("Running now")
    expect(running.nextSub).toBe("run #9")

    const waiting = homeAgentRow(agent(), {
      ...none,
      live: [liveRun({ state: "waiting" })],
    })
    expect(waiting.next).toBe("Waiting for you")
  })

  test("a webhook and a manual start say how the next run comes", () => {
    const hook = homeAgentRow(
      agent({
        triggers: [
          {
            kind: "webhook",
            signatureHeader: "x-signature",
            deliveryIdHeader: "x-delivery",
            checksInput: true,
          },
        ],
      }),
      none
    )
    expect(hook.trigger).toEqual({ kind: "event", label: "Webhook" })
    expect(hook.next).toBe("On the next delivery")

    const manual = homeAgentRow(agent(), { ...none, runs: [apiRun()] })
    expect(manual.trigger).toEqual({ kind: "manual", label: "Manual start" })
    expect(manual.next).toBe("When you start it")
    expect(manual.nextSub).toBe("last run 14:00")
    // With no finished run, the line has no length and the cost has no value.
    const fresh = homeAgentRow(agent({ pool: "plan" } as ApiAgent), none)
    expect(fresh.sub).toBe("claude-haiku-5-5 on plan limits")
    expect(fresh.avgCost).toBe("-")
  })

  test("a queued run has no bar in the strip", () => {
    const row = homeAgentRow(agent(), {
      ...none,
      runs: [
        apiRun({ number: 3, state: "queued", startedAt: null, endedAt: null }),
        apiRun({ number: 2, state: "failed" }),
        apiRun({ number: 1 }),
      ],
    })
    expect(row.strip).toEqual(["ok", "fail"])
  })

  test("a placeholder is not set up", () => {
    const placeholder: ApiPlaceholder = {
      kind: "placeholder",
      id: "later",
      description: "Comes later.",
      file: "agents/later.ts",
      order: 4,
    }
    const row = homeAgentRow(placeholder, none)
    expect(row.setup).toBe(false)
    expect(row.sub).toBe("Comes later.")
  })
})

describe("upcomingRows", () => {
  test("the coming slots are soonest first, with the typical length", () => {
    const rows = upcomingRows(
      [
        schedule({
          id: "late-s0",
          agentId: "late",
          nextRun: { at: iso(at(30, 7)), key: "late" },
        }),
        schedule({ id: "paused-s0", agentId: "paused", nextRun: null }),
        schedule(),
      ],
      new Map([["echo", [apiRun()]]]),
      now
    )
    expect(rows.map((row) => row.agentId)).toEqual(["echo", "late"])
    expect(rows[0]).toMatchObject({
      when: "Sat 07:00",
      detail: "At 07:00 (Etc/UTC), in 16h 38m",
      estimate: "4m est.",
    })
    expect(rows[1]?.estimate).toBe("")
  })
})

describe("newestRuns", () => {
  test("it sorts by the start and can leave live runs out", () => {
    const runs = [
      apiRun({ id: "old", number: 1, startedAt: iso(at(26, 9)) }),
      apiRun({ id: "live", number: 3, state: "running", endedAt: null }),
      apiRun({ id: "new", number: 2, startedAt: iso(at(27, 13)) }),
    ]
    expect(newestRuns(runs, 5, "all", now).map((r) => r.id)).toEqual([
      "live",
      "new",
      "old",
    ])
    const finished = newestRuns(runs, 1, "finished", now)
    expect(finished.map((r) => r.id)).toEqual(["new"])
    expect(finished[0]?.started).toBe("13:00")
  })
})

describe("the order of the Now list", () => {
  test("a waiting run comes first, then the newest start", () => {
    const runs = [
      liveRun({ id: "old", startedAt: iso(at(27, 13, 0)) }),
      liveRun({ id: "new", startedAt: iso(at(27, 14, 0)) }),
      liveRun({ id: "wait", state: "waiting", startedAt: iso(at(27, 12, 0)) }),
    ]
    expect([...runs].sort(nowListOrder).map((r) => r.id)).toEqual([
      "wait",
      "new",
      "old",
    ])
  })

  test("a queued run sorts by its createdAt, and no compare gives NaN", () => {
    const queued = liveRun({
      id: "queued",
      state: "queued",
      startedAt: null,
      createdAt: iso(at(27, 14, 21)),
    })
    const running = liveRun({ id: "running", startedAt: iso(at(27, 14, 0)) })
    expect(Number.isNaN(nowListOrder(queued, running))).toBe(false)
    expect(Number.isNaN(nowListOrder(running, queued))).toBe(false)
    expect([running, queued].sort(nowListOrder).map((r) => r.id)).toEqual([
      "queued",
      "running",
    ])
  })
})
