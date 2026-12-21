// The hidden Electron check of the "Needs you" filter and the tail streams
// (desktop shell spec 5.10, issue 07), on the fake runner. Value score: 85.
// The answer of an approval from a row is the main job of the app, and the
// cap of the streams keeps the list stream and the commands alive: a sixth
// stream blocks them in a browser over HTTP/1.1, with no sign in the window.
//
// The fake runner logs each open and close of a thread stream. A tail
// stream sends `tail=0`; the stream of a thread page sends none.

import { type ThreadSummary } from "@jrnxf/agents/chat/protocol"
import { expect, test, type Page } from "@playwright/test"

import {
  approvalLog,
  fakeSummary,
  startFakeRunner,
  type FakeEntry,
  type FakeRunner,
} from "../test/fake-runner"
import { startHiddenApp, type HiddenApp } from "./app"

let runner: FakeRunner
let hidden: HiddenApp
let page: Page

test.describe.configure({ mode: "serial" })

const NOW = Date.now()
const MINUTE = 60_000

/** A thread of the fake runner, with its own id from `n`. */
function thread(n: number, more: Partial<ThreadSummary>): ThreadSummary {
  return fakeSummary({
    id: `00000000-0000-4000-8000-${String(100 + n).padStart(12, "0")}`,
    ...more,
  })
}

// 8 threads that wait, the newest first. 20 idle threads sit between the
// seventh and the eighth, so the oldest one starts out of view.
const waiting = Array.from({ length: 8 }, (_, n) =>
  thread(n, {
    title: `Waits ${n}`,
    state: "waiting",
    needsYou: true,
    lastAt: NOW - (n < 7 ? n + 1 : 40) * MINUTE,
  }),
)
const idle = Array.from({ length: 20 }, (_, n) =>
  thread(20 + n, {
    title: `Idle ${n}`,
    state: "idle",
    lastAt: NOW - (10 + n) * MINUTE,
  }),
)
// The runner sets no `failed` yet (spec 5.24): the fake does.
const failed = thread(50, {
  title: "The failed one",
  state: "failed",
  lastAt: NOW - 30_000,
})
/** The id of the thread that waits, number `n`. */
const waits = (n: number): string => thread(n, {}).id
const [w0, w1, w4, w7] = [waits(0), waits(1), waits(4), waits(7)]

const sorted = (ids: readonly string[]) => [...ids].toSorted()

/** The threads with an open tail stream, sorted. */
const tails = () => sorted(runner.openStreams("tail"))

/** The commands that reached the runner, as their bodies. */
function commands(): { thread: string; body: Record<string, unknown> }[] {
  return runner.requests.flatMap((request) => {
    const match = /^\/v1\/threads\/([^/]+)\/commands$/.exec(request.path)
    if (request.method !== "POST" || match === null) return []
    return [
      {
        thread: match[1] ?? "",
        body: JSON.parse(request.body) as Record<string, unknown>,
      },
    ]
  })
}

/** The row of a thread in the sidebar. */
function row(id: string) {
  return page.locator('[data-slot="thread-row"]').filter({
    has: page.locator(`[data-slot="thin-row"][data-thread="${id}"]`),
  })
}

const needsYou = () => page.locator('[data-slot="needs-you-row"]')

test.beforeAll(async () => {
  const logs: Record<string, FakeEntry[]> = {}
  for (const summary of waiting) {
    logs[summary.id] = approvalLog(summary, `approval-${summary.title}`)
  }
  runner = await startFakeRunner({
    script: true,
    threads: [failed, ...waiting, ...idle],
    logs,
  })
  hidden = await startHiddenApp({
    env: { AGENTS_DESKTOP_RUNNER_SOCKET: runner.path },
  })
  ;({ page } = hidden)
})

test.afterAll(async () => {
  await hidden?.close()
  await runner?.stop()
})

test("5 tail streams follow the rows in view, and a failed thread gets none", async () => {
  await expect(row(w7)).toHaveCount(1, { timeout: 10_000 })
  await expect.poll(tails).toEqual(sorted(waiting.slice(0, 5).map((t) => t.id)))

  // A scroll to the oldest row opens its stream and closes one out of view.
  await row(w7).scrollIntoViewIfNeeded()
  await expect
    .poll(tails)
    .toEqual(sorted([...waiting.slice(0, 4).map((t) => t.id), w7]))
  expect(
    runner.threadStreams.some(
      (stream) => stream.thread === w4 && stream.event === "close",
    ),
  ).toBe(true)
  expect(
    runner.threadStreams.filter((stream) => stream.thread === failed.id),
  ).toEqual([])
})

test("an open thread takes one place: 4 tail streams and its own", async () => {
  await page.goto(`app://app/threads/${w1}`)
  await expect.poll(() => runner.openStreams("page")).toEqual([w1])
  await expect
    .poll(tails)
    .toEqual(sorted([w0, ...waiting.slice(2, 5).map((t) => t.id)]))
})

test("with the filter off, the band of the full list answers the approval", async () => {
  await page.goto("app://app/")
  await page.locator('[data-slot="full-list-toggle"]').click()
  const band = row(w0).locator('[data-slot="band-side"]')
  await expect(band.getByRole("button", { name: "Approve" })).toBeVisible()
  await expect(band.getByRole("button", { name: "Deny" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator('[data-slot="sidebar"][data-full]')).toHaveCount(0)
})

test("an approval answers once from the filter, and its row leaves it", async () => {
  await page.keyboard.press("Meta+Alt+KeyA")
  await expect(needsYou()).toHaveAttribute("aria-pressed", "true")
  const approve = row(w0).getByRole("button", { name: "Approve" })
  await expect(approve).toBeVisible()
  await expect(row(w0).getByRole("button", { name: "Deny" })).toBeVisible()

  await approve.dblclick()
  await expect.poll(() => commands().length).toBe(1)
  expect(commands()[0]).toMatchObject({
    thread: w0,
    body: {
      type: "approval.answer",
      approval: "approval-Waits 0",
      answer: "approve",
    },
  })

  // The thread runs again: its row leaves the filter, its stream closes.
  await expect(row(w0)).toHaveCount(0)
  await expect.poll(() => runner.openStreams("tail").includes(w0)).toBe(false)
  // Nothing more went: no second answer from the double click.
  expect(commands()).toHaveLength(1)
})

test("a failed thread shows Retry in the filter, and a click retries once", async () => {
  const retry = row(failed.id).getByRole("button", { name: "Retry" })
  await expect(retry).toBeVisible()
  await expect(row(failed.id)).toContainText("The run failed")
  await retry.click()
  await expect
    .poll(() => commands().filter((c) => c.body.type === "turn.retry"))
    .toEqual([
      {
        thread: failed.id,
        body: expect.objectContaining({ type: "turn.retry" }),
      },
    ])
  // No row offers a gap button with a real source.
  await expect(
    page.getByRole("button", { name: /^Merge|^Ask to fix/ }),
  ).toHaveCount(0)

  await page.keyboard.press("Escape")
  await expect(needsYou()).toHaveAttribute("aria-pressed", "false")
})

test("a runner with no tail read gets one read with no cursor for each tail", async () => {
  runner.tailRead = false
  const before = runner.requests.length
  await runner.restart()
  await expect.poll(tails, { timeout: 15_000 }).toHaveLength(5)
  const reads = runner.requests
    .slice(before)
    .filter((request) => /^\/v1\/threads\/[^/]+\/events/.test(request.path))
    .filter((request) => request.path.includes("tail=0"))
  for (const read of reads) {
    expect(read.path).not.toContain("after=")
    expect(read.headers["last-event-id"]).toBeUndefined()
  }
  // Each thread that waits reads once: the whole log gives its card.
  const threads = reads.map((read) => read.path.split("/")[3])
  expect(new Set(threads).size).toBe(threads.length)
  await page.keyboard.press("Meta+Alt+KeyA")
  await expect(
    row(waits(2)).getByRole("button", { name: "Approve" }),
  ).toBeVisible()
})
