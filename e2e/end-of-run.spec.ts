import { expect, test, type Page } from "@playwright/test"

import { liveRunInput } from "../scripts/fake-service"
import { watchLiveStates, type Frame, type Shift } from "./support/live-frames"
import { sharedState } from "./support/session"

// The guard of the end of a run (docs/specs/live-run-stability, wave 4). An
// owner watches a run to its end. At the end nothing on the page may move,
// and no number may go down: the page shows the end in one step.
//
// The bug it guards: at the end of a watched run the work fold closed with an
// animation and the answer jumped up, the work timer went down ("Working for
// 15s" then "Worked 0.9s"), a follow-up lost its work line and its answer
// jumped, and the answer of pr-agent pushed the pull request card down.
// Value score (docs/testing.md): 70. Each bug shows only in the painted
// frames of a live run in a real browser, and four paths reach the end in
// different ways (a plain run, a wait for the owner, two calls and a
// follow-up). No unit test of one component sees a jump between frames.

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({
  baseURL,
  storageState: sharedState(),
  viewport: { width: 1280, height: 600 },
})
// A run plays for about 10-15s, and a follow-up plays two runs.
test.setTimeout(60_000)

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// The states of a run before its end.
const liveStates: ReadonlySet<string | null> = new Set([
  "queued",
  "starting",
  "running",
  "waiting",
])

// The layout shift score that a person does not see (spec 2.2 asks for no
// move at all; 0.001 leaves room for a rounding of a sub-pixel).
const maxShift = 0.001

async function startRun(
  page: Page,
  agentId: string,
  input?: string,
): Promise<string> {
  // The service accepts a state change only with its own Origin.
  const response = await page.request.post("/api/runs", {
    data: input === undefined ? { agentId } : { agentId, input },
    headers: { origin },
  })
  expect(response.status()).toBe(201)
  const body = (await response.json()) as { run: { id: string } }
  return body.run.id
}

async function readLog(
  page: Page,
): Promise<{ frames: Frame[]; shifts: Shift[] }> {
  // Let the end settle: a fold that closes takes about 200ms, and a loaded
  // machine paints late. The page is calm when 1s passes with no new frame
  // and no shift. A clock in the header may tick for ever, so stop at 8s.
  const size = () =>
    page.evaluate(
      () =>
        (Reflect.get(window, "liveFrames") as Frame[]).length +
        (Reflect.get(window, "liveShifts") as Shift[]).length,
    )
  let last = await size()
  for (let waited = 0; waited < 8000; waited += 1000) {
    await page.waitForTimeout(1000)
    const now = await size()
    if (now === last) break
    last = now
  }
  return page.evaluate(() => ({
    frames: Reflect.get(window, "liveFrames") as Frame[],
    shifts: Reflect.get(window, "liveShifts") as Shift[],
  }))
}

/** "Working for 1m 5s" or "Worked 0.9s" in seconds, or null. */
function secondsOf(text: string): number | null {
  const match =
    /(?:Working for|Worked) ((?:\d+h ?)?(?:\d+m ?)?(?:[\d.]+s)?)/.exec(text)
  if (match === null || match[1] === undefined || match[1] === "") return null
  let total = 0
  for (const [, amount, unit] of match[1].matchAll(/([\d.]+)([hms])/g)) {
    const factor = unit === "h" ? 3600 : unit === "m" ? 60 : 1
    total += Number(amount) * factor
  }
  return total
}

/** The index of the last frame that matches, or -1. */
function lastIndex(
  frames: readonly Frame[],
  test: (frame: Frame) => boolean,
): number {
  for (let index = frames.length - 1; index >= 0; index--) {
    const frame = frames[index]
    if (frame !== undefined && test(frame)) return index
  }
  return -1
}

/**
 * Checks the end of the last run on the page. The owner watched it live, so
 * after the end nothing moves, no work timer goes down, the work line of the
 * last reply ends in the same frame as the header, and the pull request card
 * stays where it mounted.
 */
async function expectCalmEnd(
  frames: readonly Frame[],
  shifts: readonly Shift[],
): Promise<void> {
  const lastLive = lastIndex(frames, (frame) => liveStates.has(frame.state))
  const end = frames[lastLive + 1]
  const live = frames[lastLive]
  const final = frames.at(-1)
  // The guard means something only when it saw the run live and its end.
  expect(live, "a live frame").toBeDefined()
  expect(end?.state, "the end").toBe("succeeded")
  if (end === undefined || live === undefined || final === undefined) return

  await test.step("the layout shifts after the end", () => {
    const after = shifts.filter((shift) => shift.at >= live.at)
    const total = after.reduce((sum, shift) => sum + shift.value, 0)
    expect.soft(total, JSON.stringify(after)).toBeLessThan(maxShift)
    // A swap of nodes gives no shift entry, so the tops count too.
    expect.soft(final.texts, "the answer tops").toEqual(live.texts)
  })

  await test.step("a work timer goes down", () => {
    const falls: string[] = []
    const highest: number[] = []
    for (const frame of frames) {
      for (const [index, [, text]] of frame.folds.entries()) {
        const seconds = secondsOf(text)
        if (seconds === null) continue
        const before = highest[index] ?? 0
        if (seconds < before) falls.push(`fold ${index}: ${before}s to ${text}`)
        highest[index] = Math.max(before, seconds)
      }
    }
    expect.soft(falls).toEqual([])
  })

  await test.step("the work line and the header end in one frame", () => {
    // The last live frame shows the work line of the last reply. It stays,
    // and it says the end in the frame where the header does.
    const count = live.folds.length
    expect.soft(count, "a work line while live").toBeGreaterThan(0)
    expect.soft(final.folds.length, "the work lines after the end").toBe(count)
    const foldLive = lastIndex(frames, (frame) => {
      const state = frame.folds[count - 1]?.[0]
      return state === "live" || state === "waits"
    })
    expect.soft(foldLive, "the frame of the last live work line").toBe(lastLive)
    expect
      .soft(end.folds[count - 1]?.[0], "the work line at the end")
      .toBe("ended")
  })
}

/** Each frame from the first one with the card keeps its top. */
function expectStillCard(frames: readonly Frame[]): void {
  const first = frames.findIndex((frame) => frame.pr !== null)
  expect(first, "the pull request card").toBeGreaterThan(-1)
  const tops = frames.slice(first).map((frame) => frame.pr)
  expect(new Set(tops), JSON.stringify(tops)).toEqual(
    new Set([frames[first]?.pr]),
  )
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(watchLiveStates)
})

test("a plain run ends with no move", async ({ page }) => {
  const runId = await startRun(page, "echo", liveRunInput)
  await page.goto(`/runs/${runId}`)
  const view = page.locator("[data-slot=run-view]")
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  const { frames, shifts } = await readLog(page)
  await expectCalmEnd(frames, shifts)
})

test("a run that waits for the owner ends with no move", async ({ page }) => {
  const runId = await startRun(page, "ask-agent")
  await page.goto(`/runs/${runId}`)
  const view = page.locator("[data-slot=run-view]")
  await expect(view).toHaveAttribute("data-run-state", "waiting")
  // The wait counts in no work timer, so a long wait made the live timer go
  // far past the final one.
  await page.waitForTimeout(3000)
  await page
    .locator("[data-slot=approval-card]")
    .getByRole("button", { name: "Approve" })
    .click()
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  const { frames, shifts } = await readLog(page)
  await expectCalmEnd(frames, shifts)
})

test("a run with two calls to approve ends with no move", async ({ page }) => {
  const runId = await startRun(page, "ask-agent", "two")
  await page.goto(`/runs/${runId}`)
  const view = page.locator("[data-slot=run-view]")
  const approve = page
    .locator("[data-slot=approval-card]")
    .getByRole("button", { name: "Approve" })
  await expect(view).toHaveAttribute("data-run-state", "waiting")
  await approve.first().click()
  await expect(approve).toHaveCount(1)
  await approve.first().click()
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  const { frames, shifts } = await readLog(page)
  await expectCalmEnd(frames, shifts)
})

test("a follow-up of pr-agent ends with no move", async ({ page }) => {
  const runId = await startRun(page, "pr-agent")
  await page.goto(`/runs/${runId}`)
  // :visible, as the new run loads behind the shown one until it can show.
  const view = page.locator("[data-slot=run-view]:visible")
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  await expect(page.locator("[data-slot=pr-card]")).toHaveCount(1)

  await page.getByLabel("Message the agent").fill("Add a test for it.")
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect(view).not.toHaveAttribute("data-run-id", runId)
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  const { frames, shifts } = await readLog(page)
  await expectCalmEnd(frames, shifts)
  await test.step("the pull request card moves after it mounts", () => {
    expectStillCard(frames)
  })
})
