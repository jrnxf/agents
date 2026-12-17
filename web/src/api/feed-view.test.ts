import { describe, expect, test } from "bun:test"

import { feedSections, toFeedItems } from "./feed-view"

import type {
  ApiMissedSlots,
  ApiRun,
  ApiThread,
  ApiThreadEntry,
} from "@platform/http/api-types"

// The labels are in the zone of the browser, so the tests build each time
// from local fields. They pass in every zone.
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).getTime()
const iso = (ms: number) => new Date(ms).toISOString()

// Friday 27 November 2026, 14:22.
const now = at(27, 14, 22)
const today = "2026-11-27"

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

/** A thread whose newest run was created on `day` at `hour`. */
function thread(
  chain: string,
  day: number,
  hour: number,
  over: Omit<Partial<ApiThread>, "run"> & { run?: Partial<ApiRun> } = {},
): ApiThread {
  const { run, ...rest } = over
  return {
    chain,
    title: `Thread ${chain}`,
    titlePending: false,
    run: apiRun({
      chain,
      createdAt: iso(at(day, hour)),
      startedAt: iso(at(day, hour)),
      endedAt: iso(at(day, hour, 2)),
      ...run,
    }),
    agentHue: 0,
    runs: 1,
    costUsd: 0.1,
    endedMs: 120_000,
    needsYou: false,
    need: null,
    section: "settled",
    snoozedUntil: null,
    where: { kind: "agent", agentId: "echo", trigger: "manual" },
    pullRequest: null,
    queuedReason: null,
    ...rest,
  }
}

const entry = (value: ApiThread, group = "all"): ApiThreadEntry => ({
  kind: "thread",
  group,
  thread: value,
})

const missed: ApiMissedSlots = {
  id: "m1",
  agentId: "echo",
  cause: "down",
  from: iso(at(25, 22, 10)),
  to: iso(at(26, 9, 2)),
  slotCount: 1,
  firstSlot: "2026-11-26T07:00[Etc/UTC]",
  lastSlot: "2026-11-26T07:00[Etc/UTC]",
}

describe("toFeedItems", () => {
  // Bug: a follow-up moves its thread to the first page, while a page that
  // loaded before still holds the thread, so it showed two times.
  test("a thread shows once, at its first place in the pages", () => {
    const items = toFeedItems(
      [
        entry(thread("a", 27, 9)),
        entry(thread("b", 27, 8)),
        entry(thread("a", 25, 7)),
      ],
      now,
    )
    expect(items.map((item) => [item.key, item.day])).toEqual([
      ["a", "2026-11-27"],
      ["b", "2026-11-27"],
    ])
  })

  test("a missed entry sits at the start of the service that found it", () => {
    const [item] = toFeedItems(
      [
        {
          kind: "missed",
          group: "missed",
          missed,
          reason: "The service was down.",
        },
      ],
      now,
    )
    if (item?.kind !== "missed") throw new Error("not a missed entry")
    expect(item.day).toBe("2026-11-26")
    expect(item.time).toBe("09:02")
    expect(item.title).toBe("No run. The schedule was missed")
    expect(item.reason).toBe("The service was down.")
  })
})

describe("feedSections", () => {
  // Risk: a live change moves a thread into a group of a page that loaded
  // before, so one group shows two times, or its count says less than its
  // rows.
  test("keeps the order of the service, joins a split group, and counts at least its rows", () => {
    const items = toFeedItems(
      [
        entry(thread("w", 26, 9, { needsYou: true }), "needs-you"),
        entry(thread("p", 27, 9), "succeeded"),
        entry(thread("f", 26, 8), "failed"),
        entry(thread("q", 25, 9), "succeeded"),
      ],
      now,
    )
    const groups = [
      { key: "needs-you", count: 1, costUsd: 0.1, medianMs: null },
      { key: "succeeded", count: 1, costUsd: 0.2, medianMs: 134_000 },
    ]
    const sections = feedSections(items, groups, "status", today)
    expect(
      sections.map((section) => [
        section.key,
        section.head,
        section.count,
        section.items.map((item) => item.key),
      ]),
    ).toEqual([
      ["needs-you", "Needs you", 1, ["w"]],
      ["succeeded", "Passed", 2, ["p", "q"]],
      ["failed", "Failed", 1, ["f"]],
    ])
  })
})
