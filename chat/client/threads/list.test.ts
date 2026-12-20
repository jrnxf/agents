import { afterEach, expect, test } from "bun:test"

import { ownerOf } from "../owner-label"
import {
  fixtureThreads,
  gapSummary,
  HUB_RUNNER_ID,
  NOW,
  RUNNER_ID,
  summary,
} from "./fixtures"
import { groupByPlace } from "./groups"
import { readHostThreads, type HostThread } from "./host"
import { isVisible, joinLists } from "./join"
import { MARKS_KEY, memoryStorage, readMarks } from "./marks"
import { needsYouSet, ownerInputOf } from "./needs-you"
import {
  createThreadList,
  type ThreadList,
  type ThreadListSnapshot,
} from "./store"

import type { ThreadRow } from "./gaps"
import type { Fetch } from "./wire"

const HOUR = 60 * 60_000
const RUNNER_BASE = "http://app.test/runner"

type Call = { method: string; path: string }

/**
 * A runner of the protocol: its info, its list, and a list stream that
 * replays the list, sends `live`, then stays open for `push`.
 */
function fakeRunner(threads: readonly ThreadRow[]) {
  const calls: Call[] = []
  const encoder = new TextEncoder()
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null
  let cursor = 0
  const frame = (row: ThreadRow) => {
    cursor += 1
    return `event: thread\nid: ${cursor}\ndata: ${JSON.stringify({ summary: row })}\n\n`
  }
  const fetch: Fetch = async (input, init) => {
    const path = new URL(input).pathname.replace("/runner", "")
    calls.push({ method: init?.method ?? "GET", path })
    if (path === "/v1/info") {
      return Response.json({
        kind: "runner",
        id: RUNNER_ID,
        name: "Mac",
        versions: { min: 1, max: 1 },
      })
    }
    if (path === "/v1/threads") return Response.json({ threads, next: null })
    if (path === "/v1/threads/events") {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller
          const replay = threads.map(frame).join("")
          controller.enqueue(
            encoder.encode(`${replay}event: live\ndata: {}\n\n`),
          )
          init?.signal?.addEventListener("abort", () => controller.close(), {
            once: true,
          })
        },
      })
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      })
    }
    return Response.json(
      { code: "not_found", message: "No path." },
      { status: 404 },
    )
  }
  return {
    fetch,
    calls,
    /** Sends a `thread` frame on the open stream. */
    push(row: ThreadRow) {
      stream?.enqueue(encoder.encode(frame(row)))
    },
  }
}

const stops: (() => void)[] = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
})

/** The next snapshot that passes `holds`, as the store tells its listeners. */
function until(
  list: ThreadList,
  holds: (snapshot: ThreadListSnapshot) => boolean,
): Promise<ThreadListSnapshot> {
  return new Promise((resolve) => {
    const check = () => {
      const snapshot = list.snapshot()
      if (!holds(snapshot)) return
      stop()
      resolve(snapshot)
    }
    const stop = list.subscribe(check)
    stops.push(stop)
    check()
  })
}

/** A store on a fake runner, read until its stream is live. */
async function liveList(threads: readonly ThreadRow[]) {
  const runner = fakeRunner(threads)
  const storage = memoryStorage()
  const list = createThreadList({
    sources: [{ key: "runner", kind: "runner", baseUrl: RUNNER_BASE }],
    storage,
    fetch: runner.fetch,
    now: () => NOW,
  })
  const abort = new AbortController()
  stops.push(() => abort.abort())
  void list.start(abort.signal)
  // `live` is the last frame of the replay, and the only one that notifies.
  await until(
    list,
    (snapshot) => snapshot.loaded && snapshot.all.length === threads.length,
  )
  return { list, runner, storage }
}

// Bug: a thread showed twice when the hub and the runner both list it.
test("a thread that the runner and the hub both list shows once, from the runner", () => {
  const shared = summary({ title: "Shared", seq: 12 })
  const hubCopy = { ...shared, title: "Shared (hub copy)", seq: 30 }
  const other = summary({ runner: HUB_RUNNER_ID, title: "On the other Mac" })
  const joined = joinLists(
    [
      { source: "hub", kind: "hub", summaries: [hubCopy, other] },
      { source: "runner", kind: "runner", summaries: [shared] },
    ],
    RUNNER_ID,
  )
  expect(
    joined.map((thread) => [thread.summary.title, thread.source, thread.place]),
  ).toEqual([
    ["Shared", "runner", "mac"],
    ["On the other Mac", "hub", "remote"],
  ])
})

function hostThread(chain: string, more: Partial<HostThread> = {}): HostThread {
  return {
    chain,
    title: `Thread ${chain}`,
    needsYou: false,
    need: null,
    snoozedUntil: null,
    where: { kind: "repository", repository: "acme/web", branch: "main" },
    run: {
      state: "succeeded",
      model: "claude-opus-5-5",
      createdAt: "2026-12-20T09:00:00.000Z",
      startedAt: "2026-12-20T09:00:01.000Z",
      endedAt: "2026-12-20T09:10:00.000Z",
    },
    runs: 1,
    ...more,
  }
}

// Bug: a host thread in two sections of the sidebar answer showed twice.
test("the host threads show once each, in their repository group", async () => {
  const api = hostThread("chain-api", {
    where: { kind: "repository", repository: "acme/api", branch: null },
    needsYou: true,
    need: { kind: "failed", since: "2026-12-20T09:10:00.000Z" },
    run: { ...hostThread("x").run, state: "failed" },
  })
  const web = hostThread("chain-web")
  const agent = hostThread("chain-agent", {
    where: { kind: "agent", agentId: "digest" },
  })
  const answers: Record<string, unknown> = {
    "/api/threads/sidebar": {
      needsYou: [api],
      working: [],
      snoozed: [],
      settled: [web],
      settledCursor: "cursor-1",
    },
    // The settled page overlaps the sidebar.
    "/api/threads": { threads: [web, agent], nextCursor: null },
  }
  const fetch: Fetch = async (input) =>
    Response.json(answers[new URL(input).pathname] ?? {})
  const rows = await readHostThreads(fetch, "http://host.test")
  const joined = joinLists(
    [{ source: "host", kind: "host", summaries: rows }],
    null,
  )
  expect(
    groupByPlace(joined.filter(isVisible)).map((group) => [
      group.key,
      group.threads.map((thread) => thread.summary.id),
    ]),
  ).toEqual([
    ["acme/api", ["chain-api"]],
    ["acme/web", ["chain-web"]],
    ["", ["chain-agent"]],
  ])
  // The host says the failed thread needs you, and so does `ownerOf`.
  const set = needsYouSet(joined, {
    marks: { seen: {}, snoozes: {} },
    now: NOW,
  })
  expect([...set]).toEqual(["chain-api"])
})

// Bug: the needs-you count differs from the rows in the filter.
test("the needs-you count is the count of threads for which ownerOf gives you", async () => {
  const threads = fixtureThreads()
  const { list } = await liveList(threads)
  const snapshot = list.snapshot()
  const visible = threads.filter((row) => !row.archived)
  const you = visible.filter(
    (row) =>
      ownerOf(ownerInputOf(row, { seenSeq: row.seenSeq ?? 0, now: NOW }))
        .who === "you",
  )
  expect(you.map((row) => row.title)).toEqual([
    "Add the export button",
    "Bump the parser",
    "Move the cron to UTC",
    "Rewrite the docs index",
  ])
  expect(snapshot.counts).toEqual({ open: 6, needYou: 4, working: 1 })
  expect([...snapshot.needsYou].toSorted()).toEqual(
    you.map((row) => row.id).toSorted(),
  )
})

// Bug: opening a thread sent `PUT /seen`, which the real runner does not serve.
test("with no seen path, opening a thread sends no PUT and moves the local mark", async () => {
  const failed = gapSummary({
    state: "idle",
    seq: 20,
    seenSeq: 14,
    lastResult: {
      status: "error",
      subtype: "error_during_execution",
      cancelled: false,
    },
  })
  const { list, runner, storage } = await liveList([failed])
  expect(list.snapshot().needsYou.has(failed.id)).toBe(true)

  await list.markSeen(failed.id)

  expect(runner.calls.filter((call) => call.method !== "GET")).toEqual([])
  expect(readMarks(storage).seen).toEqual({ [failed.id]: 20 })
  expect(storage.get(MARKS_KEY)).not.toBeNull()
  expect(list.snapshot().needsYou.has(failed.id)).toBe(false)
})

// Bug: a snoozed thread stayed in the count, or never came back.
test("a snoozed Mac thread leaves the set and comes back at its time or a new turn", async () => {
  const waiting = gapSummary({ state: "waiting", seq: 12, lastResult: null })
  const { list, runner } = await liveList([waiting])
  expect(list.snapshot().counts.needYou).toBe(1)

  await list.snooze(waiting.id, NOW + HOUR)
  const snoozed = list.snapshot()
  expect([snoozed.needsYou.size, snoozed.counts.needYou]).toEqual([0, 0])

  // The clock passes the hour.
  const context = { marks: snoozed.marks, now: NOW + HOUR + 1 }
  expect(needsYouSet(snoozed.threads, context).has(waiting.id)).toBe(true)

  // A new turn starts and waits again, within the hour.
  runner.push({ ...waiting, seq: 15 })
  const back = await until(list, (snapshot) => snapshot.needsYou.size === 1)
  expect(back.counts.needYou).toBe(1)
})
