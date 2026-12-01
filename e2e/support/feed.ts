// A fixed run history for the tests of the run feed. The fixture agents of
// the fake service set no fold label and have no schedule, so the service
// cannot make a fold, a missed slot or a queued run on demand. The answer of
// GET /api/agents/:id/runs is built here, from fixed runs, with the feed
// function of the service itself. So the folds, the counts and the filter
// are the real ones.
import type { Page } from "@playwright/test"

import type {
  AllRunsResponse,
  ApiMissedSlots,
  ApiRun,
  ApiStoreEntry,
  RunListResponse,
  StoreResponse,
} from "../../platform/http/api-types"
import { buildFeed, parseFeedFilter } from "../../platform/runs/feed"

export type History = { runs: ApiRun[]; missed: ApiMissedSlots[] }

const zeroTokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * Nineteen runs and one missed slot, newest first: a queued run, a live run,
 * a waiting run, a failed run, a fold over four days, a cancelled run, a
 * missed slot and a fold of one day. The times count back from `nowMs`.
 */
export function history(agentId: string, nowMs: number = Date.now()): History {
  const iso = (ms: number) => new Date(ms).toISOString()
  const run = (
    number: number,
    startMs: number,
    seconds: number | null,
    over: Partial<ApiRun>
  ): ApiRun => ({
    id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    agentId,
    number,
    state: "succeeded",
    trigger: { kind: "manual", detail: null },
    retryOf: null,
    input: null,
    title: `Check the notes, round ${number}`,
    pool: "api",
    resultSentence: null,
    foldLabel: null,
    resultUrl: null,
    workspace: null,
    failedStep: null,
    failureMessage: null,
    failureKind: null,
    failureDetail: null,
    costUsd: 0.04 + (number % 4) * 0.01,
    tokens: { ...zeroTokens, inputTokens: 4000, outputTokens: 300 },
    createdAt: iso(startMs),
    startedAt: iso(startMs),
    endedAt: seconds === null ? null : iso(startMs + seconds * 1000),
    ...over,
  })
  const failure = "demo.read_note returned 502 Bad Gateway at step 3"
  const runs: ApiRun[] = [
    run(19, nowMs - 1 * MINUTE, null, {
      state: "queued",
      startedAt: null,
      costUsd: 0,
    }),
    run(18, nowMs - 3 * MINUTE, null, { state: "running", costUsd: 0.02 }),
    run(17, nowMs - 12 * MINUTE, null, {
      state: "waiting",
      resultSentence: "Wants to save the note weekly-plan",
    }),
    run(16, nowMs - 2 * HOUR, 68, {
      state: "failed",
      failedStep: 3,
      failureMessage: failure,
      failureKind: "tool",
      resultSentence: failure,
    }),
    run(15, nowMs - 1 * DAY - 2 * HOUR, 104, {
      resultSentence: "Saved the note weekly-plan",
    }),
    // One run each day with one fold label: a fold over four days.
    ...[14, 13, 12, 11].map((number, index) =>
      run(number, nowMs - (2 + index) * DAY - 3 * HOUR, 95 + index * 7, {
        resultSentence: "Read 4 notes. Nothing changed",
        foldLabel: "nothing changed",
      })
    ),
    run(10, nowMs - 6 * DAY - 1 * HOUR, 41, {
      state: "cancelled",
      resultSentence: "You cancelled the run at step 2",
    }),
    // Three runs in one hour with one fold label: a fold of one day.
    ...[9, 8, 7].map((number, index) =>
      run(number, nowMs - 8 * DAY - index * 20 * MINUTE, 80, {
        resultSentence: "Read 2 notes. No note is new",
        foldLabel: "no new note",
      })
    ),
    ...[6, 5, 4, 3, 2, 1].map((number, index) =>
      run(number, nowMs - (9 + index) * DAY - 4 * HOUR, 120 + number, {
        resultSentence: `Saved the note of round ${number}`,
      })
    ),
  ]
  const missed: ApiMissedSlots[] = [
    {
      id: "00000000-0000-4000-8000-00000000f001",
      agentId,
      cause: "down",
      from: iso(nowMs - 7 * DAY - 9 * HOUR),
      to: iso(nowMs - 7 * DAY),
      slotCount: 1,
      firstSlot: "2026-01-01T07:00[Etc/UTC]",
      lastSlot: "2026-01-01T07:00[Etc/UTC]",
    },
  ]
  return { runs, missed }
}

/** The answer of the service for one page of a history. */
export function runList(
  data: History,
  query: URLSearchParams,
  pageSize: number
): RunListResponse {
  const filter = parseFeedFilter(query.get("filter")) ?? "all"
  const before = query.get("before")
  const sorted = [...data.runs].sort((a, b) => b.number - a.number)
  const rest =
    before === null ? sorted : sorted.filter((r) => r.number < Number(before))
  const runs = rest.slice(0, pageSize)
  const last = runs[runs.length - 1]
  // The counts cover the whole history, and the missed entries show on the
  // first page only, as in the route of the service.
  const counts = buildFeed({ ...data, filter: "all" }).counts
  const missed = before === null ? data.missed : []
  const feed = buildFeed({ runs, missed, filter, counts })
  return {
    runs,
    nextCursor: rest.length > pageSize && last ? last.number : null,
    missed,
    feed: feed.entries,
    counts: feed.counts,
  }
}

/**
 * Serves the history as the runs of one agent. It returns the queries of the
 * requests, so a test can check the filter that the page asked for.
 */
export async function serveHistory(
  page: Page,
  agentId: string,
  data: History,
  pageSize = 50
): Promise<URLSearchParams[]> {
  const queries: URLSearchParams[] = []
  await page.route(`**/api/agents/${agentId}/runs?*`, (route) => {
    const query = new URL(route.request().url()).searchParams
    queries.push(query)
    return route.fulfill({ json: runList(data, query, pageSize) })
  })
  return queries
}

/** Serves fixed keys as the store of one agent. */
export async function serveStore(
  page: Page,
  agentId: string,
  entries: ApiStoreEntry[]
) {
  const body: StoreResponse = { entries }
  // Only the read: a write goes on to the service.
  await page.route(`**/api/agents/${agentId}/store`, (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: body })
      : route.fallback()
  )
}

export function storeEntries(nowMs: number = Date.now()): ApiStoreEntry[] {
  const iso = (ms: number) => new Date(ms).toISOString()
  return [
    {
      key: "last_sent_at",
      value: "2026-01-01T07:04:12Z",
      updatedAt: iso(nowMs - 7 * HOUR),
      writtenBy: "agent",
    },
    {
      key: "seen_ids",
      value: Array.from({ length: 1284 }, (_, index) => `id-${index}`),
      updatedAt: iso(nowMs - 7 * HOUR),
      writtenBy: "agent",
    },
    {
      key: "feeds",
      value: ["https://example.com/a.xml", "https://example.com/b.xml"],
      updatedAt: iso(nowMs - 20 * DAY),
      writtenBy: "owner",
    },
    {
      key: "recipient",
      value: "you@example.com",
      updatedAt: iso(nowMs - 40 * DAY),
      writtenBy: null,
    },
  ]
}

/**
 * The histories of two agents as one list: the runs of the second agent get
 * their own ids and run on a trigger that depends on their number. The
 * second agent starts 7 minutes after the first, so the two interleave.
 */
export function twoAgents(
  first: string,
  second: string,
  nowMs: number = Date.now()
): History {
  const a = history(first, nowMs)
  const b = history(second, nowMs - 7 * MINUTE)
  const kinds = ["webhook", "schedule", "manual"] as const
  const runs = [
    ...a.runs,
    ...b.runs.map((run) => ({
      ...run,
      id: run.id.replace("8000", "8001"),
      trigger: { kind: kinds[run.number % 3]!, detail: null },
    })),
  ]
  // The missed slot of the second agent has its own id too.
  const missed = [
    ...a.missed,
    ...b.missed.map((entry) => ({
      ...entry,
      id: entry.id.replace("8000", "8001"),
    })),
  ]
  return { runs, missed }
}

/** The answer of GET /api/runs for one page of a history of many agents. */
export function allRunList(
  data: History,
  query: URLSearchParams,
  pageSize: number
): AllRunsResponse {
  const filter = parseFeedFilter(query.get("filter")) ?? "all"
  const agent = query.get("agent")
  const trigger = query.get("trigger")
  const before = query.get("before")
  const stamp = (run: ApiRun) => `${Date.parse(run.createdAt)}_${run.id}`
  const cut = data.runs.filter(
    (run) =>
      (agent === null || run.agentId === agent) &&
      (trigger === null || run.trigger.kind === trigger)
  )
  const sorted = [...cut].sort((a, b) => {
    const [ams, aid] = stamp(a).split("_") as [string, string]
    const [bms, bid] = stamp(b).split("_") as [string, string]
    return Number(bms) - Number(ams) || (aid < bid ? 1 : -1)
  })
  const start =
    before === null ? 0 : sorted.findIndex((run) => stamp(run) === before) + 1
  const runs = sorted.slice(start, start + pageSize)
  const last = runs[runs.length - 1]
  const missed =
    before === null && (trigger === null || trigger === "schedule")
      ? data.missed.filter((entry) => agent === null || entry.agentId === agent)
      : []
  const counts = buildFeed({ runs: cut, missed, filter: "all" }).counts
  const feed = buildFeed({ runs, missed, filter, counts })
  return {
    runs,
    nextCursor: start + pageSize < sorted.length && last ? stamp(last) : null,
    missed,
    feed: feed.entries,
    counts: feed.counts,
  }
}

/** Serves a history as GET /api/runs, and returns the queries it saw. */
export async function serveAllRuns(
  page: Page,
  data: History,
  pageSize = 50
): Promise<URLSearchParams[]> {
  const queries: URLSearchParams[] = []
  // Only the list: the pattern leaves out /api/runs/:id.
  await page.route(/\/api\/runs\?/, (route) => {
    const query = new URL(route.request().url()).searchParams
    queries.push(query)
    return route.fulfill({ json: allRunList(data, query, pageSize) })
  })
  return queries
}
