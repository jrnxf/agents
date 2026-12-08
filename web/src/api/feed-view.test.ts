import { describe, expect, test } from "bun:test"

import { feedChips, feedSections, toFeedItems, toThreadItem } from "./feed-view"

import type {
  ApiMissedSlots,
  ApiRun,
  ApiThread,
  ApiThreadCounts,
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
    resultLevel: null,
    resultUrl: null,
    pullRequest: null,
    handoff: null,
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
    run: apiRun({
      chain,
      createdAt: iso(at(day, hour)),
      startedAt: iso(at(day, hour)),
      endedAt: iso(at(day, hour, 2)),
      ...run,
    }),
    runs: 1,
    costUsd: 0.1,
    endedMs: 120_000,
    needsYou: false,
    pullRequest: null,
    queuedReason: null,
    ...rest,
  }
}

const entry = (value: ApiThread): ApiThreadEntry => ({
  kind: "thread",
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

function counts(over: Partial<ApiThreadCounts> = {}): ApiThreadCounts {
  return {
    all: 0,
    "needs-you": 0,
    "pull-request": 0,
    queued: 0,
    running: 0,
    waiting: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    missed: 0,
    ...over,
  }
}

describe("toFeedItems", () => {
  test("the entries of several pages are in one order", () => {
    // The missed entry comes with the first page. It is older than the first
    // thread of the second page.
    const pages: ApiThreadEntry[][] = [
      [
        entry(thread("d", 27, 7)),
        entry(thread("c", 26, 7)),
        {
          kind: "missed",
          missed: { ...missed, to: iso(at(24, 9)) },
          reason: "",
        },
      ],
      [entry(thread("b", 25, 7)), entry(thread("a", 23, 7))],
    ]
    const items = toFeedItems(pages.flat(), now)
    expect(items.map((item) => item.key)).toEqual([
      "d",
      "c",
      "b",
      "missed-m1",
      "a",
    ])
  })

  // Bug: a follow-up moves its thread to the first page, while a page that
  // loaded before still holds the thread, so it showed two times.
  test("a thread shows once, at its newest run, and a pinned thread not at all", () => {
    const items = toFeedItems(
      [
        entry(thread("a", 27, 9)),
        entry(thread("b", 27, 8)),
        entry(thread("a", 25, 7)),
      ],
      now,
      new Set(["b"]),
    )
    expect(items.map((item) => [item.key, item.day])).toEqual([
      ["a", "2026-11-27"],
    ])
  })

  test("a missed entry sits at the start of the service that found it", () => {
    const [item] = toFeedItems(
      [{ kind: "missed", missed, reason: "The service was down." }],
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
  test("with all threads: needs you, running, then the days", () => {
    const waiting = toThreadItem(
      thread("w", 26, 9, { needsYou: true, run: { state: "waiting" } }),
      now,
    )
    const running = toThreadItem(
      thread("r", 27, 13, { run: { state: "running", endedAt: null } }),
      now,
    )
    const items = toFeedItems(
      [
        entry(thread("t", 27, 9)),
        entry(thread("y", 26, 9)),
        entry(thread("o", 24, 9)),
      ],
      now,
    )
    const sections = feedSections([waiting, running], items, "all", today)
    expect(
      sections.map((section) => [
        section.key,
        section.items.map((item) => item.key),
      ]),
    ).toEqual([
      ["needs-you", ["w"]],
      ["running", ["r"]],
      ["2026-11-27", ["t"]],
      ["2026-11-26", ["y"]],
      ["2026-11-24", ["o"]],
    ])
    // Another filter is one flat list.
    expect(
      feedSections([], items, "failed", today).map((section) => [
        section.key,
        section.items.length,
      ]),
    ).toEqual([["failed", 3]])
  })
})

describe("feedChips", () => {
  // Risk: a count that falls to zero leaves the row. For the active filter,
  // the feed would show a filter with no chip to see or clear it.
  test("the active filter keeps its count when it falls to zero", () => {
    const chips = feedChips(counts({ all: 1 }), "running")
    expect(chips.map((chip) => chip.filter)).toEqual(["all", "running"])
  })
})
