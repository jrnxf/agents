import { describe, expect, test } from "bun:test"
import type {
  ApiFeedCounts,
  ApiFeedEntry,
  ApiMissedSlots,
  ApiRun,
} from "@platform/http/api-types"

import { feedChips, feedHead, feedSummary, toFeedItems } from "./feed-view"
import { localDay, localTime } from "./view"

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

const missed: ApiMissedSlots = {
  id: "m1",
  agentId: "echo",
  from: iso(at(25, 22, 10)),
  to: iso(at(26, 9, 2)),
  slotCount: 1,
  firstSlot: "2026-11-26T07:00[Etc/UTC]",
  lastSlot: "2026-11-26T07:00[Etc/UTC]",
}

function counts(over: Partial<ApiFeedCounts> = {}): ApiFeedCounts {
  return {
    all: 0,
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
  test("a run keeps its place, its day and its time", () => {
    const [item] = toFeedItems([{ kind: "run", run: apiRun() }], now)
    expect(item?.kind).toBe("run")
    expect(item?.key).toBe("run-1")
    expect(item?.agent).toBe("echo")
    expect(item?.day).toBe("2026-11-27")
    expect(item?.time).toBe("14:00")
  })

  test("a queued run carries the reason of the service", () => {
    const entries: ApiFeedEntry[] = [
      {
        kind: "queued",
        run: apiRun({ state: "queued", startedAt: null, endedAt: null }),
        reason: "Waits for a free slot or for budget.",
      },
    ]
    const [item] = toFeedItems(entries, now)
    expect(item?.kind).toBe("queued")
    if (item?.kind !== "queued") return
    expect(item.reason).toBe("Waits for a free slot or for budget.")
    expect(item.run.status).toBe("scheduled")
  })

  test("a fold sums the length and the cost of its runs", () => {
    const runs = [3, 2, 1].map((number) =>
      apiRun({
        number,
        foldLabel: "nothing new",
        costUsd: 0.05,
        createdAt: iso(at(24 + number, 7, 0)),
        startedAt: iso(at(24 + number, 7, 0)),
        endedAt: iso(at(24 + number, 7, 2)),
      })
    )
    const [item] = toFeedItems(
      [{ kind: "fold", label: "nothing new", runs }],
      now
    )
    expect(item?.kind).toBe("fold")
    if (item?.kind !== "fold") return
    expect(item.key).toBe("fold-run-3")
    expect(item.runs.map((run) => run.n)).toEqual([3, 2, 1])
    expect(item.day).toBe("2026-11-27")
    expect(item.firstDay).toBe("2026-11-25")
    expect(item.dur).toBe("6m 00s")
    expect(item.cost).toBe("$0.15")
  })

  test("a fold says when its runs were", () => {
    const fold = (starts: number[]) => {
      const runs = starts.map((start, index) =>
        apiRun({
          number: starts.length - index,
          createdAt: iso(start),
          startedAt: iso(start),
          endedAt: iso(start + 60_000),
        })
      )
      const [item] = toFeedItems([{ kind: "fold", label: "x", runs }], now)
      if (item?.kind !== "fold") throw new Error("not a fold")
      return item.span
    }
    // One run on each day.
    expect(fold([at(27, 7), at(26, 7), at(25, 7)])).toBe("one each day")
    // All on one day: the hours of the oldest and of the newest run.
    expect(fold([at(27, 9), at(27, 8, 30), at(27, 8)])).toBe("08:00 to 09:00")
    // Two runs on one of several days: no short words fit.
    expect(fold([at(27, 9), at(27, 8), at(26, 8)])).toBe("")
  })

  test("the entries of several pages are in one order", () => {
    // The missed entry comes with the first page. It is older than the first
    // run of the second page.
    const run = (number: number, day: number) =>
      apiRun({
        number,
        createdAt: iso(at(day, 7)),
        startedAt: iso(at(day, 7)),
        endedAt: iso(at(day, 7, 2)),
      })
    const pages: ApiFeedEntry[][] = [
      [
        { kind: "run", run: run(4, 27) },
        { kind: "run", run: run(3, 26) },
        {
          kind: "missed",
          missed: { ...missed, to: iso(at(24, 9)) },
          reason: "",
        },
      ],
      [
        { kind: "run", run: run(2, 25) },
        { kind: "run", run: run(1, 23) },
      ],
    ]
    const items = toFeedItems(pages.flat(), now)
    expect(items.map((item) => item.key)).toEqual([
      "run-4",
      "run-3",
      "run-2",
      "missed-m1",
      "run-1",
    ])
  })

  test("two entries of one time keep the order of the service", () => {
    const start = iso(at(27, 7))
    const items = toFeedItems(
      [2, 1].map((number) => ({
        kind: "run",
        run: apiRun({ number, createdAt: start, startedAt: start }),
      })),
      now
    )
    expect(items.map((item) => item.key)).toEqual(["run-2", "run-1"])
  })

  test("a run takes its day from the time that sorts it, and shows its start time", () => {
    // The service pages by createdAt. A run queued at 23:58 that starts at
    // 00:03 sits between the runs that were created around it.
    const run = (number: number, created: number, started: number) =>
      apiRun({
        number,
        createdAt: iso(created),
        startedAt: iso(started),
        endedAt: iso(started + 60_000),
      })
    const items = toFeedItems(
      [
        { kind: "run", run: run(3, at(27, 0, 1), at(27, 0, 1)) },
        { kind: "run", run: run(2, at(26, 23, 59), at(26, 23, 59)) },
        { kind: "run", run: run(1, at(26, 23, 58), at(27, 0, 3)) },
      ],
      now
    )
    expect(items.map((item) => item.key)).toEqual(["run-3", "run-2", "run-1"])
    expect(items.map((item) => feedHead(item, "2026-11-27"))).toEqual([
      "Today, Fri 27 Nov",
      "Yesterday, Thu 26 Nov",
      "Yesterday, Thu 26 Nov",
    ])
    expect(items[2]?.time).toBe("00:03")
    if (items[2]?.kind !== "run") throw new Error("not a run")
    expect(items[2].run.day).toBe("2026-11-26")
    expect(items[2].run.time).toBe("00:03")
  })

  test("a fold with no run gives no entry", () => {
    expect(toFeedItems([{ kind: "fold", label: "x", runs: [] }], now)).toEqual(
      []
    )
  })

  test("a missed entry sits at the start of the service that found it", () => {
    const [item] = toFeedItems(
      [{ kind: "missed", missed, reason: "The service was down." }],
      now
    )
    expect(item?.kind).toBe("missed")
    if (item?.kind !== "missed") return
    const found = new Date(missed.to)
    expect(item.day).toBe(localDay(found))
    expect(item.time).toBe(localTime(found))
    expect(item.title).toBe("No run. The schedule was missed")
    expect(item.reason).toBe("The service was down.")
  })

  test("a missed entry of several slots names their number", () => {
    const [item] = toFeedItems(
      [{ kind: "missed", missed: { ...missed, slotCount: 3 }, reason: "" }],
      now
    )
    if (item?.kind !== "missed") throw new Error("not a missed entry")
    expect(item.title).toBe("No runs. The schedule was missed 3 times")
  })
})

describe("feedHead", () => {
  const item = (day: number) =>
    toFeedItems(
      [
        {
          kind: "run",
          run: apiRun({
            createdAt: iso(at(day, 9)),
            startedAt: iso(at(day, 9)),
          }),
        },
      ],
      now
    )[0]

  test("this day, the day before, and an older day", () => {
    const today = "2026-11-27"
    const [a, b, c] = [item(27), item(26), item(25)]
    if (!a || !b || !c) throw new Error("no item")
    expect(feedHead(a, today)).toBe("Today, Fri 27 Nov")
    expect(feedHead(b, today)).toBe("Yesterday, Thu 26 Nov")
    expect(feedHead(c, today)).toBe("Wed 25 Nov")
  })

  test("a fold over several days has their range", () => {
    const runs = [26, 25, 24].map((day, index) =>
      apiRun({
        number: 3 - index,
        createdAt: iso(at(day, 7)),
        startedAt: iso(at(day, 7)),
        endedAt: iso(at(day, 7, 1)),
      })
    )
    const [fold] = toFeedItems([{ kind: "fold", label: "x", runs }], now)
    if (!fold) throw new Error("no fold")
    expect(feedHead(fold, "2026-11-27")).toBe("24 Nov to 26 Nov")
  })
})

describe("feedChips", () => {
  test("the count of all runs always shows, the others when not zero", () => {
    const chips = feedChips(
      counts({ all: 5, succeeded: 3, failed: 1, queued: 1 }),
      "all"
    )
    expect(chips.map((chip) => chip.filter)).toEqual([
      "all",
      "succeeded",
      "failed",
      "queued",
    ])
    expect(chips.map((chip) => `${chip.count} ${chip.label}`)).toEqual([
      "5 runs",
      "3 passed",
      "1 failed",
      "1 queued",
    ])
  })

  test("the active filter keeps its count when it falls to zero", () => {
    const chips = feedChips(counts({ all: 1, succeeded: 1 }), "waiting")
    expect(chips.map((chip) => chip.filter)).toEqual([
      "all",
      "succeeded",
      "waiting",
    ])
    expect(chips[0]?.label).toBe("run")
  })
})

describe("feedSummary", () => {
  test("the median length and the cost of the runs that passed or failed", () => {
    const runs = [
      apiRun({ costUsd: 0.1, endedAt: iso(at(27, 14, 1)) }),
      apiRun({ costUsd: 0.2, endedAt: iso(at(27, 14, 3)), state: "failed" }),
      apiRun({ costUsd: 0.3, endedAt: iso(at(27, 14, 9)) }),
      apiRun({ costUsd: 9, state: "running", endedAt: null }),
    ]
    expect(feedSummary(runs, true)).toEqual(["median 3m 00s", "$0.60 in total"])
  })

  test("with older runs not loaded, it names the runs that it covers", () => {
    expect(feedSummary([apiRun(), apiRun()], false)).toEqual([
      "median 4m 00s",
      "$0.20 in the newest 2 runs",
    ])
  })

  test("no finished run gives no line", () => {
    expect(feedSummary([], true)).toEqual([])
    expect(feedSummary([apiRun({ state: "running" })], true)).toEqual([])
  })
})
