import {
  followTail,
  listFrames,
  SourceError,
  type Fetch,
  type ListFrame,
  type ThreadRow,
} from "@jrnxf/tiller/chat/client"
import { afterEach, expect, jest, test } from "bun:test"

import { reduceCredentials } from "../credential-view"
import { initialLiveRuns, parseLiveFrame, reduceLiveRuns } from "../live-frames"
import { followLive } from "../live-stream"
import {
  CLOSE_AFTER_MS,
  CLOSE_REQUEST_MS,
  createStreamHub,
  encodeMessage,
} from "./hub"

import type { ApiCredentialPause, ApiLiveRun } from "@platform/http/api-types"

const ORIGIN = "https://app.example.com"

afterEach(() => {
  jest.useRealTimers()
})

/** Waits for a state, through the turns of the promise queue. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 5000; turn++) {
    if (check()) return
    await Promise.resolve()
  }
  throw new Error(`Never reached: ${what}`)
}

type Upstream = {
  url: URL
  /** The `Last-Event-ID` of the request. */
  cursor: string | null
  send(event: string, data: unknown, id?: string): void
  end(): void
  closed: boolean
}

/** The service: each stream request it got, and refusals to answer next. */
function fakeService() {
  const requests: Upstream[] = []
  const refusals: Response[] = []
  let calls = 0
  const fetch: Fetch = async (input, init) => {
    calls += 1
    const refusal = refusals.shift()
    if (refusal !== undefined) return refusal
    let body: ReadableStreamDefaultController<Uint8Array> | null = null
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        body = controller
      },
    })
    const upstream: Upstream = {
      url: new URL(input),
      cursor: new Headers(init?.headers).get("last-event-id"),
      send(event, data, id) {
        const message = { event, id: id ?? null, data: JSON.stringify(data) }
        body?.enqueue(encodeMessage(message))
      },
      end() {
        upstream.closed = true
        body?.close()
      },
      closed: false,
    }
    init?.signal?.addEventListener("abort", () => {
      upstream.closed = true
    })
    requests.push(upstream)
    return new Response(stream, {
      headers: { "content-type": "text/event-stream" },
    })
  }
  return {
    fetch,
    requests,
    get calls() {
      return calls
    },
    refuseNext(response: Response) {
      refusals.push(response)
    },
  }
}

let nextThread = 0
function summary(title: string): ThreadRow {
  nextThread += 1
  return {
    id: `00000000-0000-4000-8000-${String(nextThread).padStart(12, "0")}`,
    runner: "runner-mac",
    title,
    state: "idle",
    needsYou: false,
    place: { repository: "acme/web", branch: "fix/login" },
    provider: "claude",
    model: "claude-opus-5-5",
    firstAt: Date.UTC(2026, 11, 20, 9),
    lastAt: Date.UTC(2026, 11, 20, 11),
    seq: 12,
    archived: false,
  }
}

/**
 * A tab's thread list: the real `listFrames`, and the rows and the cursor as
 * `listStream` keeps them. A replay waits in a side list until `live`. A body
 * that ends is read again at once, from the cursor.
 */
function listTab(fetch: Fetch) {
  const controller = new AbortController()
  const tab = {
    rows: new Map<string, ThreadRow>(),
    cursor: null as string | null,
    live: false,
    error: null as unknown,
    leave: () => controller.abort(),
  }
  let replay: Map<string, ThreadRow> | null = null
  let replayCursor: string | null = null
  const mark = (cursor: string | null) => {
    if (cursor === null) return
    if (replay === null) tab.cursor = cursor
    else replayCursor = cursor
  }
  const apply = (frame: ListFrame) => {
    const rows = replay ?? tab.rows
    switch (frame.type) {
      case "thread":
        rows.set(frame.summary.id, frame.summary)
        mark(frame.cursor)
        break
      case "thread.gone":
        rows.delete(frame.thread)
        mark(frame.cursor)
        break
      case "reset":
        tab.cursor = null
        replay = new Map()
        replayCursor = null
        break
      case "live":
        if (replay !== null) {
          tab.rows = replay
          tab.cursor = replayCursor
          replay = null
        }
        tab.live = true
        break
      case "info":
        break
    }
  }
  void (async () => {
    while (!controller.signal.aborted) {
      replay = tab.cursor === null ? new Map() : null
      replayCursor = null
      try {
        const frames = listFrames(
          fetch,
          ORIGIN,
          tab.cursor,
          "exclude",
          controller.signal,
        )
        for await (const frame of frames) apply(frame)
      } catch (error) {
        if (!controller.signal.aborted) tab.error = error
        return
      }
    }
  })()
  return tab
}

const titles = (tab: { rows: Map<string, ThreadRow> }) =>
  [...tab.rows.values()].map((row) => row.title).toSorted()

// The bug: a second tab opens its own list stream and the cap of 6
// connections fills again; a tab that opens later shows a thread that was
// deleted before it opened.
test("three tabs share one list request, and a late tab sees no deleted thread", async () => {
  const service = fakeService()
  const hub = createStreamHub({ fetch: service.fetch, origin: ORIGIN })
  const tabs = [listTab(hub.fetch), listTab(hub.fetch), listTab(hub.fetch)]
  await until(() => service.requests.length === 1, "the list request")
  const [upstream] = service.requests
  const login = summary("Fix the login form")
  const docs = summary("Write the docs")
  const old = summary("Old spike")
  upstream?.send("thread", { summary: login }, "c1")
  upstream?.send("thread", { summary: docs }, "c2")
  upstream?.send("thread", { summary: old }, "c3")
  upstream?.send("live", { type: "live" })
  await until(() => tabs.every((tab) => tab.rows.size === 3), "three rows")

  upstream?.send("thread.gone", { thread: old.id }, "c4")
  upstream?.send("thread", { summary: { ...docs, title: "Docs" } }, "c5")
  await until(() => tabs.every((tab) => tab.cursor === "c5"), "the changes")

  const late = listTab(hub.fetch)
  await until(() => late.live, "the late tab at live")
  expect(titles(late)).toEqual(["Docs", "Fix the login form"])
  expect(late.cursor).toBe("c5")
  for (const tab of tabs) {
    expect(titles(tab)).toEqual(["Docs", "Fix the login form"])
  }
  expect(service.requests).toHaveLength(1)
  for (const tab of [...tabs, late]) tab.leave()
})

const liveRun = (id: string, state: ApiLiveRun["state"]): ApiLiveRun => ({
  id,
  agentId: "echo",
  number: 1,
  title: `Echo ${id}`,
  state,
  chain: id,
  threadTitle: `Echo ${id}`,
  threadRuns: 1,
  continues: null,
  step: null,
  startedAt: null,
  createdAt: "2026-12-20T09:00:00.000Z",
})

const planPause: ApiCredentialPause = {
  pool: "plan",
  variable: "CLAUDE_CODE_OAUTH_TOKEN",
  pausedAt: "2026-12-20T08:00:00.000Z",
  status: 401,
  runId: null,
  waiting: { runs: 2, agents: ["inbox"] },
  checkedAt: null,
  checkResult: null,
}

/** A tab's live runs and pauses, as `useLiveRuns` reduces them. */
function liveTab(fetch: Fetch) {
  const tab = {
    runs: initialLiveRuns,
    pauses: [] as ApiCredentialPause[],
    leave: () => {},
  }
  tab.leave = followLive({
    fetch,
    url: "/api/events",
    onFrame: (name, event) => {
      const frame = parseLiveFrame(name, event.data)
      if (frame === null) return "continue"
      tab.runs = reduceLiveRuns(tab.runs, frame)
      if (frame.type === "credentials") {
        tab.pauses = reduceCredentials(tab.pauses, frame)
      }
      return "continue"
    },
    onConnection: () => {},
  })
  return tab
}

// The bug: a second tab shows no live run and no paused pool until the next
// change, because the shared stream sent the snapshot before it joined.
test("a late tab gets the live runs of now and the open credential pauses", async () => {
  const service = fakeService()
  const hub = createStreamHub({ fetch: service.fetch, origin: ORIGIN })
  const first = liveTab(hub.fetch)
  await until(() => service.requests.length === 1, "the live request")
  const [upstream] = service.requests
  expect(upstream?.url.href).toBe(`${ORIGIN}/api/events`)
  upstream?.send("snapshot", {
    type: "snapshot",
    runs: [liveRun("r1", "running")],
  })
  upstream?.send("credentials", { type: "credentials", pools: [planPause] })
  upstream?.send("run", { type: "run", run: liveRun("r2", "running") })
  upstream?.send("run", { type: "run", run: liveRun("r1", "succeeded") })
  await until(() => first.runs.length === 1 && first.runs[0]?.id === "r2", "r2")

  const late = liveTab(hub.fetch)
  await until(
    () => late.runs.length > 0 && late.pauses.length > 0,
    "the catch-up",
  )
  expect(late.runs.map((run) => run.id)).toEqual(["r2"])
  expect(late.pauses.map((pause) => pause.pool)).toEqual(["plan"])
  expect(service.requests).toHaveLength(1)
  first.leave()
  late.leave()
})

// The bug: a tab that shares the stream stays on "connecting" after the
// device was removed, and never says "Pair again".
test("a refusal reaches each tab with its status and body through listFrames", async () => {
  const service = fakeService()
  const hub = createStreamHub({ fetch: service.fetch, origin: ORIGIN })
  service.refuseNext(
    Response.json(
      { error: { code: "signin_required", message: "Sign in again." } },
      { status: 401, headers: { "retry-after": "30" } },
    ),
  )
  const tabs = [listTab(hub.fetch), listTab(hub.fetch)]
  await until(() => tabs.every((tab) => tab.error !== null), "the refusals")
  for (const tab of tabs) {
    expect(tab.error).toBeInstanceOf(SourceError)
    if (!(tab.error instanceof SourceError)) continue
    expect(tab.error.status).toBe(401)
    expect(tab.error.isSigninRequired).toBe(true)
    expect(tab.error.message).toBe("Sign in again.")
  }
  expect(service.calls).toBe(1)
})

// The bug: after a sign-out, a new tab shows the threads of the removed
// device from the cache of the hub.
test("a refusal drops the replay cache, so a later tab gets no thread of the old sign-in", async () => {
  const service = fakeService()
  const hub = createStreamHub({ fetch: service.fetch, origin: ORIGIN })
  const first = listTab(hub.fetch)
  await until(() => service.requests.length === 1, "the list request")
  const [upstream] = service.requests
  upstream?.send("thread", { summary: summary("Old device thread") }, "c1")
  upstream?.send("live", { type: "live" })
  await until(() => first.live, "the first tab at live")

  // The service removes the device: it ends the stream, then refuses.
  service.refuseNext(
    Response.json(
      { error: { code: "signin_required", message: "Sign in again." } },
      { status: 401 },
    ),
  )
  upstream?.end()
  await until(() => first.error !== null, "the refusal")

  const next = listTab(hub.fetch)
  await until(() => service.requests.length === 2, "the next request")
  const [, fresh] = service.requests
  expect(fresh?.cursor).toBeNull()
  fresh?.send("live", { type: "live" })
  await until(() => next.live, "the next tab at live")
  expect(titles(next)).toEqual([])
  next.leave()
})

// The bug: when the shared stream ends at its max age, each tab reads the
// whole list again, or a tab misses a change of the gap.
test("after a max-age end one new request resumes from the cursor, and a gap change shows in each tab", async () => {
  const service = fakeService()
  const hub = createStreamHub({ fetch: service.fetch, origin: ORIGIN })
  const tabs = [listTab(hub.fetch), listTab(hub.fetch)]
  await until(() => service.requests.length === 1, "the list request")
  const [upstream] = service.requests
  const login = summary("Fix the login form")
  upstream?.send("thread", { summary: login }, "c1")
  upstream?.send("thread", { summary: summary("Write the docs") }, "c2")
  upstream?.send("live", { type: "live" })
  await until(() => tabs.every((tab) => tab.cursor === "c2"), "both at c2")

  upstream?.end()
  await until(() => service.requests.length === 2, "the next request")
  const [, resumed] = service.requests
  expect(resumed?.cursor).toBe("c2")
  resumed?.send("thread", { summary: { ...login, title: "Login" } }, "c3")
  resumed?.send("live", { type: "live" })
  await until(() => tabs.every((tab) => tab.cursor === "c3"), "both at c3")
  for (const tab of tabs)
    expect(titles(tab)).toEqual(["Login", "Write the docs"])
  expect(service.requests).toHaveLength(2)
  for (const tab of tabs) tab.leave()
})

// The bug: the tail of a closed tab held its connection for 5s, so a tail
// swap went past the cap of 2 over HTTP/1.1 and stalled reads.
test("the last tab to leave closes the request soon, and a tab inside 5s resumes from the cache", async () => {
  const service = fakeService()
  const hub = createStreamHub({ fetch: service.fetch, origin: ORIGIN })
  const thread = summary("Waits for you").id
  const follow = () => {
    const controller = new AbortController()
    const tab = { cards: 0, leave: () => controller.abort() }
    void followTail({
      fetch: hub.fetch,
      base: ORIGIN,
      thread,
      signal: controller.signal,
      onCard: () => {
        tab.cards += 1
      },
    })
    return tab
  }
  const first = follow()
  await until(() => service.requests.length === 1, "the tail request")
  const [tail] = service.requests
  expect(tail?.url.pathname).toBe(`/v1/threads/${thread}/events`)
  tail?.send("live", { type: "live" })
  await until(() => first.cards === 1, "the first card")
  const second = follow()
  await until(() => second.cards === 1, "the late card")
  expect(service.requests).toHaveLength(1)

  jest.useFakeTimers()
  first.leave()
  jest.advanceTimersByTime(CLOSE_AFTER_MS)
  expect(tail?.closed).toBe(false)
  second.leave()
  jest.advanceTimersByTime(CLOSE_REQUEST_MS - 1)
  expect(tail?.closed).toBe(false)
  jest.advanceTimersByTime(1)
  expect(tail?.closed).toBe(true)

  // The list request closes as soon, but its cache and its cursor stay.
  const reader = listTab(hub.fetch)
  await until(() => service.requests.length === 2, "the list request")
  const [, list] = service.requests
  list?.send("thread", { summary: summary("Fix the login form") }, "c1")
  list?.send("thread", { summary: summary("Write the docs") }, "c2")
  list?.send("live", { type: "live" })
  await until(() => reader.cursor === "c2", "the reader at c2")
  reader.leave()
  jest.advanceTimersByTime(CLOSE_REQUEST_MS)
  expect(list?.closed).toBe(true)

  jest.advanceTimersByTime(1000 - CLOSE_REQUEST_MS)
  const back = listTab(hub.fetch)
  await until(() => back.live, "the tab inside 5s at live")
  expect(titles(back)).toEqual(["Fix the login form", "Write the docs"])
  expect(service.requests).toHaveLength(3)
  expect(service.requests[2]?.cursor).toBe("c2")
  back.leave()

  // With no tab for 5s, the cache and the cursor are gone.
  jest.advanceTimersByTime(CLOSE_AFTER_MS)
  const late = listTab(hub.fetch)
  await until(() => service.requests.length === 4, "the request after 5s")
  expect(service.requests[3]?.cursor).toBeNull()
  late.leave()
})
