import { describe, expect, test } from "bun:test"

import {
  activityRows,
  agentTile,
  averageSeconds,
  homeAgentRow,
  inWords,
  newestRuns,
  slotLabel,
  todayStats,
  waitingRows,
} from "./home-view"

import type {
  ApiAgent,
  ApiLiveRun,
  ApiRun,
  ApiSchedule,
} from "@platform/http/api-types"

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
    continues: null,
    chain: "chain-1",
    input: null,
    title: "Echo",
    pool: "api",
    resultSentence: "Read the note",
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
    models: ["claude-haiku-5-5"],
    efforts: ["low", "medium", "high", "xhigh", "max"],
    modelsByStrength: ["claude-haiku-5-5"],
    modelPick: false,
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
    chain: "live-1",
    threadTitle: "Echo",
    threadRuns: 1,
    continues: null,
    ...over,
  }
}

const none = { schedules: [], runs: [], live: [], nowMs: now }

describe("the labels of a time", () => {
  test("a slot names today, tomorrow, a weekday or a date", () => {
    expect(slotLabel(at(27, 18), now)).toBe("Today 18:00")
    expect(slotLabel(at(28, 7), now)).toBe("Tomorrow 07:00")
    expect(slotLabel(at(30, 7), now)).toBe("Mon 07:00")
    expect(slotLabel(new Date(2026, 11, 12, 7).getTime(), now)).toBe(
      "12 Dec 07:00",
    )
  })

  test("the wait counts days, hours and minutes", () => {
    expect(inWords(at(28, 7), now)).toBe("in 16h 38m")
    expect(inWords(at(27, 15), now)).toBe("in 38m")
    expect(inWords(at(29, 17, 22), now)).toBe("in 2d 3h")
    expect(inWords(now + 20_000, now)).toBe("in under 1m")
    expect(inWords(now - 60_000, now)).toBe("in under 1m")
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

describe("homeAgentRow", () => {
  test("a schedule gives the next slot, the strip and the average cost", () => {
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
      { ...none, schedules: [schedule()], runs: [apiRun()] },
    )
    expect(row.next).toBe("Tomorrow 07:00")
    expect(row.nextSub).toBe("in 16h 38m")
    expect(row.strip).toEqual(["ok"])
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

  // The bug: a paused schedule beside a webhook said "Paused", but each
  // delivery still starts a run.
  test("a paused schedule does not hide an event trigger", () => {
    const row = homeAgentRow(
      agent({
        triggers: [
          {
            kind: "webhook",
            source: null,
            signatureHeader: "x-signature",
            deliveryIdHeader: "x-delivery",
            checksInput: false,
            issueLabel: null,
          },
        ],
      }),
      { ...none, schedules: [schedule({ paused: true, nextRun: null })] },
    )
    expect(row.next).toBe("On the next delivery")
    expect(row.nextSub).toBe("schedule paused, no run yet")
  })

  // The bug: a ticket agent said "Manual start" and "When you start it".
  test("a ticket agent waits for a ready ticket, not for a start", () => {
    const row = homeAgentRow(
      agent({
        triggers: [
          {
            kind: "tickets",
            repositories: null,
            openPullRequestsWithoutCard: [],
          },
        ],
      }),
      none,
    )
    expect(row.trigger).toEqual({ kind: "event", label: "Tickets" })
    expect(row.next).toBe("When an approved ticket is ready")
  })

  // The bugs: two webhook sources said "Webhook and 1 more", and a webhook
  // beside tickets named only the delivery as the next run.
  test("event triggers count once for each kind, and mixed kinds name no one kind", () => {
    const hook = (source: string) => ({
      kind: "webhook" as const,
      source,
      signatureHeader: "x-signature",
      deliveryIdHeader: "x-delivery",
      checksInput: false,
      issueLabel: null,
    })
    const tickets = {
      kind: "tickets" as const,
      repositories: null,
      openPullRequestsWithoutCard: [],
    }
    const twoHooks = homeAgentRow(
      agent({ triggers: [hook("a"), hook("b")] }),
      none,
    )
    expect(twoHooks.trigger.label).toBe("Webhook")
    expect(twoHooks.next).toBe("On the next delivery")

    const mixed = homeAgentRow(
      agent({ triggers: [hook("a"), hook("b"), tickets] }),
      none,
    )
    expect(mixed.trigger.label).toBe("Webhook and 1 more")
    expect(mixed.next).toBe("On the next event")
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

describe("agentTile", () => {
  test("a run that waits for the owner shows before the next slot", () => {
    const tile = agentTile(agent(), {
      ...none,
      schedules: [schedule()],
      runs: [apiRun()],
      live: [liveRun({ state: "waiting" })],
    })
    expect(tile).toMatchObject({ dot: "attn", state: "Waiting for you" })
  })

  test("an idle agent shows its next slot and the result of its last run", () => {
    const tile = agentTile(agent(), {
      ...none,
      schedules: [schedule()],
      runs: [
        apiRun({ number: 2, state: "failed" }),
        apiRun({ number: 1, state: "succeeded" }),
      ],
    })
    expect(tile).toMatchObject({ dot: "fail", state: "Sat 07:00" })
    // Two runs fill the last two of the bars. The rest stay empty.
    expect(tile.bars.slice(-3)).toEqual(["empty", "ok", "fail"])
  })

  test("an agent with a missing env variable is broken, with a live run too", () => {
    const tile = agentTile(agent({ missingEnv: ["GITHUB_TOKEN"] }), {
      ...none,
      live: [liveRun()],
    })
    expect(tile).toMatchObject({
      dot: "fail",
      state: "Broken",
      stateNote: "Not set: GITHUB_TOKEN",
    })
  })
})

describe("activityRows", () => {
  test("the run of a ticket node does not show a second time", () => {
    const runs = [
      apiRun({ id: "ticket-run", number: 3, state: "running", endedAt: null }),
      apiRun({ id: "ended", number: 2, startedAt: iso(at(27, 13)) }),
    ]
    const rows = activityRows(runs, new Set(["ticket-run"]), 5, now)
    expect(rows.map((r) => r.id)).toEqual(["ended"])
  })

  test("a run that has not ended opens its thread, and an ended one its run", () => {
    const runs = [
      apiRun({ id: "live", number: 3, state: "waiting", endedAt: null }),
      apiRun({ id: "failed", number: 2, state: "failed" }),
    ]
    const rows = activityRows(runs, new Set(), 5, now)
    expect(rows.map((r) => [r.thread, r.mark, r.word])).toEqual([
      ["chain-1", "attn", "Needs you"],
      [null, "fail", "Failed"],
    ])
  })
})

describe("todayStats", () => {
  test("only the runs of this day count", () => {
    const stats = todayStats(
      new Map([
        [
          "echo",
          [
            apiRun({ number: 3, state: "failed", costUsd: 0.5 }),
            apiRun({ number: 2, costUsd: 0.25 }),
            apiRun({ number: 1, costUsd: 9, startedAt: iso(at(26, 9)) }),
          ],
        ],
      ]),
      [schedule()],
      20,
      now,
    )
    expect(stats).toEqual({
      runs: "2",
      cost: "$0.75",
      failed: 1,
      next: "Sat 07:00",
    })
  })

  test("a full list of runs of this day gives a count with a plus", () => {
    const full = [apiRun({ number: 2 }), apiRun({ number: 1 })]
    expect(todayStats(new Map([["echo", full]]), [], 2, now).runs).toBe("2+")
    // The oldest run of the list is of another day, so the day is whole.
    const whole = [
      apiRun({ number: 2 }),
      apiRun({ number: 1, startedAt: iso(at(26, 9)) }),
    ]
    expect(todayStats(new Map([["echo", whole]]), [], 2, now).runs).toBe("1")
  })
})

describe("Waiting for you", () => {
  const offer = (n: number, endedAt: number) =>
    apiRun({
      id: `offer-${n}`,
      number: n,
      endedAt: iso(endedAt),
      handoff: {
        agentId: "builder",
        label: "Fix it",
        repository: null,
        task: "Fix the test.",
        state: "open",
        takenBy: null,
      },
    })

  // The bug: a run that blocks on a question of the owner drops off Home
  // behind a week of handoff offers, and an offer stays after its 7d.
  test("a waiting run drops off Home behind five handoff offers", () => {
    const offers = [1, 2, 3, 4, 5].map((n) => offer(n, at(27, 9 + n)))
    const old = offer(6, at(20, 14, 21))
    const asking = liveRun({ id: "ask-1", state: "waiting" })
    const { rows, more } = waitingRows(
      [liveRun({ state: "running" }), asking],
      [...offers, old],
      now,
    )
    expect(rows.map((row) => row.id)).toEqual([
      "ask-1",
      "offer-5",
      "offer-4",
      "offer-3",
      "offer-2",
    ])
    expect(more).toBe(1)
  })
})
