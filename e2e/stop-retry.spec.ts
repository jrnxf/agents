import { expect, test, type Locator, type Page } from "@playwright/test"
import { writeFile } from "node:fs/promises"

import { gatePath, heldSteerInput } from "../scripts/fake-service"
import { sharedState } from "./support/session"

// The guard of the stop and the retry (docs/specs/live-run-stability). A
// failure, a retry or a queued steer changes the run page in place: no frame
// with a blank transcript, no pinned bar over the buttons it stands for, no
// scroll that falls to the top and climbs back, and no layout shift that the
// owner did not cause. Each bug lived for one or two frames (17-33ms), so a
// screenshot almost never catches one. The watcher is the one of
// e2e/live-states.spec.ts: a MutationObserver marks the page as changed, and
// the next animation frame reads it. A read of the log also reads the page at
// once (pageFlush), so an entry is a state of the page, not always a painted
// frame.
//
// The bugs it guards: the transcript blanks or jumps to the top when a run
// fails or a retry opens, a pinned bar pops over the composer while its
// buttons show, and a queued steer grows the composer and shrinks it with no
// click.
// Value score (docs/testing.md): 70. The failure and the retry are the paths
// where an owner acts on a broken run. No unit test sees a painted frame, and
// e2e/live-states.spec.ts plays no failure, retry or steer.

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL, storageState: sharedState() })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// A short window, so the work of the failed run is taller than the
// transcript and the scroll must follow it.
test.use({ viewport: { width: 1280, height: 460 } })

// The layout shift that the owner did not cause, as a sum. One shift of the
// composer was 0.011 to 0.017. A text that grows by a pixel is about 0.0001.
const shiftLimit = 0.001

/** One read of the run page, at an animation frame or at a flush. */
type Frame = {
  /** The time of the read, from requestAnimationFrame or performance.now(). */
  at: number
  path: string
  /** The visible run views. */
  views: number
  /** data-run-state of the visible run view. */
  state: string | null
  /** The visible text of the transcript. */
  text: number
  /** The visible call rows of the transcript. */
  steps: number
  /** The retry button of the transcript shows in the frame of the scroll. */
  retryInView: boolean
  /** The retry button of the transcript is in the page, in view or not. */
  retry: boolean
  /** A pinned bar paints, shown or one that should wait hidden. */
  bar: boolean
  scrollTop: number | null
  /** How far the scroll is from the end. */
  gap: number | null
  /** How far the transcript can scroll. */
  room: number | null
  /**
   * How far the last message of the transcript reaches under the top of the
   * queue of the composer, while the queue shows.
   */
  cover: number | null
}

type Shift = { at: number; value: number; input: boolean; nodes: string }
type Recorded = {
  frames: Frame[]
  shifts: Shift[]
  marks: Record<string, number>
}

// Runs in the page before its own scripts. The page gets only the source of
// this function, so its helpers live inside it.
function watchPage(): void {
  // The threads of parallel tests join the sidebar list and move its rows.
  // The guard hides that list, so each shift it sees is on this page.
  const hideThreads = new CSSStyleSheet()
  hideThreads.replaceSync('nav[aria-label="Threads"] { display: none }')
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, hideThreads]
  const frames: Frame[] = []
  const shifts: Shift[] = []
  const marks: Record<string, number> = {}
  Reflect.set(window, "pageLog", { frames, shifts, marks })
  let changed = true
  let last = ""
  // What a person can see: not hidden, and not in a panel that closes, which
  // counts as gone from the frame its close starts.
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const visible = (element: Element) =>
    element.checkVisibility({ visibilityProperty: true }) &&
    element.closest("[data-slot=collapsible-content][data-closed]") === null
  // The pinned bar also hides by its opacity, on the scroll of the
  // transcript (useBarFade).
  const painted = (element: Element) =>
    visible(element) && element.checkVisibility({ opacityProperty: true })
  const read = (at: number): Frame => {
    const views = [
      ...document.querySelectorAll<HTMLElement>("[data-slot=run-view]"),
    ].filter((view) => visible(view))
    const view = views[0]
    const transcript = view?.querySelector('[aria-label="Run transcript"]')
    const scroller = transcript?.closest<HTMLElement>(
      "[data-slot=message-scroller-viewport]",
    )
    let text = 0
    if (transcript != null) {
      const walker = document.createTreeWalker(transcript, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node !== null;) {
        const parent = node.parentElement
        if (parent !== null && visible(parent)) {
          text += (node.textContent ?? "").trim().length
        }
        node = walker.nextNode()
      }
    }
    const steps = [
      ...(transcript?.querySelectorAll("[data-slot=step]") ?? []),
    ].filter((step) => visible(step)).length
    const retry = [...(transcript?.querySelectorAll("button") ?? [])].find(
      (button) =>
        visible(button) &&
        (button.textContent ?? "").trim().startsWith("Retry from"),
    )
    let retryInView = false
    if (retry !== undefined && scroller != null) {
      const box = retry.getBoundingClientRect()
      const frame = scroller.getBoundingClientRect()
      retryInView = box.top >= frame.top && box.bottom <= frame.bottom
    }
    // The bar that waits hidden for the end (data-pinned-hidden) counts too
    // when it paints.
    const bar = [
      ...document.querySelectorAll(
        "[data-slot=pinned-bar], [data-pinned-hidden]",
      ),
    ].some((element) => painted(element))
    const queue = document.querySelector("[data-slot=composer-queue]")
    const last = [
      ...(transcript?.querySelectorAll("[data-message-id]") ?? []),
    ].at(-1)
    const cover =
      queue !== null && visible(queue) && last !== undefined
        ? Math.round(
            last.getBoundingClientRect().bottom -
              queue.getBoundingClientRect().top,
          )
        : null
    return {
      at,
      path: location.pathname,
      views: views.length,
      state: view?.dataset.runState ?? null,
      text,
      steps,
      retryInView,
      retry: retry !== undefined,
      bar,
      scrollTop: scroller == null ? null : Math.round(scroller.scrollTop),
      gap:
        scroller == null
          ? null
          : Math.round(
              scroller.scrollHeight -
                scroller.scrollTop -
                scroller.clientHeight,
            ),
      room:
        scroller == null ? null : scroller.scrollHeight - scroller.clientHeight,
      cover,
    }
  }
  const record = (at: number) => {
    if (document.body === null) return
    changed = false
    const frame = read(at)
    const key = JSON.stringify({ ...frame, at: 0 })
    if (key !== last) {
      last = key
      frames.push(frame)
    }
  }
  const tick = (at: number) => {
    if (changed) record(at)
    requestAnimationFrame(tick)
  }
  // A frame waits for the next tick, so a read right after a change in the
  // page misses it. The test flushes before each read: the log then holds
  // the page as it is now.
  Reflect.set(window, "pageFlush", () => record(performance.now()))
  new MutationObserver(() => {
    changed = true
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })
  // A scroll changes no node, so it marks the page as changed too.
  document.addEventListener(
    "scroll",
    () => {
      changed = true
    },
    { capture: true, passive: true },
  )
  requestAnimationFrame(tick)
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const shift = entry as PerformanceEntry & {
        value: number
        hadRecentInput: boolean
        sources?: { node?: Node | null }[]
      }
      shifts.push({
        at: shift.startTime,
        value: shift.value,
        input: shift.hadRecentInput,
        nodes: (shift.sources ?? [])
          .map((source) => {
            const node = source.node
            if (!(node instanceof Element)) return node?.nodeName ?? "?"
            const own = node.getAttribute("data-slot") ?? node.nodeName
            // A bare "DIV" names no part, so the entry names the part that
            // holds the node: "DIV in input-group-addon".
            const part = node.parentElement
              ?.closest("[data-slot]")
              ?.getAttribute("data-slot")
            return part == null ? own : `${own} in ${part}`
          })
          .join(", "),
      })
    }
  }).observe({ type: "layout-shift", buffered: true })
}

async function mark(page: Page, name: string): Promise<void> {
  await page.evaluate((key) => {
    const log = Reflect.get(window, "pageLog") as Recorded
    log.marks[key] = performance.now()
  }, name)
}

/**
 * Waits until the page showed no change for `quietMs`: the scroll settled,
 * and a late bar had its time to show. Each poll flushes first, so a change
 * that no tick recorded yet (the scroll of the step before) starts the wait.
 */
async function settled(page: Page, quietMs = 400): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const flush = Reflect.get(window, "pageFlush") as () => void
          flush()
          const log = Reflect.get(window, "pageLog") as Recorded
          return performance.now() - (log.frames.at(-1)?.at ?? 0)
        }),
      { message: "the page keeps changing", intervals: [100] },
    )
    .toBeGreaterThanOrEqual(quietMs)
}

/** The log, with the page as it is now as the last frame. */
async function recorded(page: Page): Promise<Recorded> {
  return page.evaluate(() => {
    const flush = Reflect.get(window, "pageFlush") as () => void
    flush()
    return Reflect.get(window, "pageLog") as Recorded
  })
}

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
  const { run } = (await response.json()) as { run: { id: string } }
  return run.id
}

const ms = (value: number) => `${Math.round(value)}ms`

/** The frames in which the pinned bar shows while its buttons show too. */
function barOverTarget(frames: readonly Frame[], zero: number): string[] {
  return frames
    .filter((frame) => frame.bar && frame.retryInView)
    .map((frame) => `at ${ms(frame.at - zero)}, the bar shows over the retry`)
}

/** The frames with no run view, or with no visible transcript. */
function blankFrames(frames: readonly Frame[], zero: number): string[] {
  return frames
    .filter((frame) => frame.views === 0 || frame.text === 0)
    .map(
      (frame) =>
        `at ${ms(frame.at - zero)}, ${frame.views === 0 ? "no run view" : "a blank transcript"} on ${frame.path}`,
    )
}

/**
 * A scroll that falls to the top of a transcript taller than its frame and
 * climbs back: the owner sees the top for a frame, then the end again. A
 * scroll that was at the top all along and follows a taller transcript does
 * not count.
 */
function scrollResets(frames: readonly Frame[], zero: number): string[] {
  const found: string[] = []
  let down = false
  for (const [index, frame] of frames.entries()) {
    if (frame.scrollTop === null) continue
    if (frame.scrollTop > 0) {
      down = true
      continue
    }
    const fell = down && (frame.room ?? 0) > 1
    down = false
    if (!fell) continue
    const back = frames
      .slice(index + 1)
      .find((next) => next.scrollTop !== null && next.scrollTop > 0)
    if (back === undefined) continue
    found.push(
      `at ${ms(frame.at - zero)}, the scroll fell to the top, ${frame.gap}px from the end, and went to ${back.scrollTop} at ${ms(back.at - zero)}`,
    )
  }
  return found
}

/** The layout shifts that the owner did not cause, from `from` on. */
function quietShifts(
  shifts: readonly Shift[],
  from: number,
  to = Infinity,
): Shift[] {
  return shifts.filter(
    (shift) => !shift.input && shift.at >= from && shift.at < to,
  )
}

function sum(shifts: readonly Shift[]): number {
  return shifts.reduce((total, shift) => total + shift.value, 0)
}

/** Opens a new run of failing-tool and waits for its failure to show. */
async function failedRun(page: Page): Promise<string> {
  await page.addInitScript(watchPage)
  const runId = await startRun(page, "failing-tool")
  await page.goto(`/runs/${runId}`)
  await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
    "data-run-state",
    "failed",
  )
  await expect(
    page.getByRole("button", { name: "Retry from step 4" }).first(),
  ).toBeVisible()
  return runId
}

test("a failure shows in place, at the end of the transcript", async ({
  page,
}) => {
  await failedRun(page)
  await settled(page)
  const { frames, shifts } = await recorded(page)
  const start = frames.findIndex((frame) => frame.state === "failed")
  expect(start).toBeGreaterThan(-1)
  const failed = frames.slice(start)
  const zero = failed[0]?.at ?? 0

  await test.step("the pinned bar shows over the retry", () => {
    expect.soft(barOverTarget(failed, zero)).toEqual([])
  })
  await test.step("a frame of the failed run has no work", () => {
    expect
      .soft(
        failed
          .filter((frame) => frame.steps === 0 || frame.text === 0)
          .map((frame) => `at ${ms(frame.at - zero)}, the work is gone`),
      )
      .toEqual([])
  })
  await test.step("the retry shows away from the end", () => {
    // The failure adds the work and the retry at the end, and the scroll
    // follows the end. The retry must land at the end in the frame it shows.
    const first = failed.find((frame) => frame.retry)
    expect.soft(first?.gap ?? 0).toBeLessThanOrEqual(1)
  })
  await test.step("the scroll goes to the top and back", () => {
    expect.soft(scrollResets(frames, zero)).toEqual([])
  })
  await test.step("the layout shifts with no input", () => {
    const quiet = quietShifts(shifts, frames[0]?.at ?? 0)
    expect.soft(sum(quiet), JSON.stringify(quiet)).toBeLessThan(shiftLimit)
  })
  await test.step("a fling to the end steps back", async () => {
    // The owner flings from the top to the end with one large wheel. The bar
    // shows away from the end and goes at the end. Its room must not come
    // with it there, or the browser clamps the scroll back by the height of
    // the bar when the bar goes (useBarRoom).
    const viewport = page.locator("[data-slot=message-scroller-viewport]")
    const box = await viewport.boundingBox()
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + 40)
    await page.mouse.wheel(0, -10_000)
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollTop))
      .toBe(0)
    await expect(page.locator("[data-slot=pinned-bar]")).toBeVisible()
    await settled(page)
    const from = (await recorded(page)).frames.length
    await page.mouse.wheel(0, 10_000)
    // The wheel scrolls a frame or more later: wait for the end, then for
    // the step back that the bar would make as it goes.
    await expect
      .poll(() =>
        viewport.evaluate(
          (element) =>
            element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1)
    await settled(page)
    const fling = (await recorded(page)).frames.slice(from)
    const tops = fling.map((frame) => frame.scrollTop ?? 0)
    expect.soft(tops.at(-1), JSON.stringify(tops)).toBe(Math.max(...tops))
    // The retry comes into view in the frame that reaches the end, and the
    // bar must be gone in that frame.
    expect.soft(barOverTarget(fling, fling[0]?.at ?? 0)).toEqual([])
  })
  await test.step("the bar that waits hidden shows over the retry", async () => {
    // A follow-up that did not go stays under the retry. A long one puts the
    // retry out of the frame at the end, so the bar shows there, and it
    // waits hidden while the retry is in view (useLeftAtEnd). The owner
    // scrolls up with the wheel first. The scroller follows the end for 180ms
    // after each resize, and a script scroll in that window does not stop the
    // follow: the next resize takes the view back to the end. A wheel stops
    // it at once.
    await page.route("**/api/runs/*/follow-up", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "The service is not ready." }),
      }),
    )
    const lines = Array.from({ length: 30 }, (_, n) => `Line ${n + 1}.`)
    await page.getByLabel("Message the agent").fill(lines.join("\n\n"))
    await page.getByRole("button", { name: "Send", exact: true }).click()
    await expect(page.locator("[data-slot=send-failure]")).toBeVisible()
    const viewport = page.locator("[data-slot=message-scroller-viewport]")
    const atEnd = await viewport.evaluate((element) => element.scrollTop)
    const box = await viewport.boundingBox()
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + 40)
    await page.mouse.wheel(0, -600)
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollTop))
      .toBeLessThan(atEnd - 100)
    await page
      .locator('[aria-label="Run transcript"]')
      .getByRole("button", { name: "Retry from step 4" })
      .evaluate((button) => button.scrollIntoView({ block: "center" }))
    await settled(page)
    await expect(page.locator("[data-pinned-hidden]")).toHaveCount(1)
    // The bar waits hidden in the page now, and `recorded` flushes, so the
    // last frame is the page with the hidden bar.
    const last = (await recorded(page)).frames.at(-1)
    expect(last?.retryInView).toBe(true)
    expect(last?.bar, "the hidden bar paints over the retry").toBe(false)
  })
})

for (const retry of [
  // A retry from step 4 plays echo-read and passes. A retry from the start
  // plays the first run again and fails (scripts/fake-service.ts).
  { from: "step 4", button: "Retry from step 4", ends: "succeeded" },
  { from: "the start", button: "Retry from the start", ends: "failed" },
]) {
  test(`a retry from ${retry.from} opens in place`, async ({ page }) => {
    const runId = await failedRun(page)
    await settled(page)
    // A stream that answers in 150ms, as on a phone. A page that opens a new
    // stream for the retry shows its skeleton for that long, and on a fast
    // machine for a frame at most.
    await page.route("**/api/runs/*/events*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 150))
      await route.continue()
    })
    await mark(page, "retry")
    await page.getByRole("button", { name: retry.button }).first().click()
    // A retry from step 4 is in the thread of the run, a retry from the
    // start in a new thread, which shows only the new run.
    await expect(page).toHaveURL(
      retry.ends === "succeeded"
        ? new RegExp(`/threads/${runId}$`)
        : new RegExp(`/threads/(?!${runId}$)`),
    )
    const view = page.locator("[data-slot=run-view]:visible")
    await expect(view).toHaveAttribute("data-run-state", retry.ends, {
      timeout: 20_000,
    })
    await settled(page)
    const { frames, shifts, marks } = await recorded(page)
    const clicked = marks.retry ?? 0
    const after = frames.filter((frame) => frame.at >= clicked)
    expect(after.some((frame) => frame.path.startsWith("/threads/"))).toBe(true)

    await test.step("the pinned bar shows over the retry", () => {
      expect.soft(barOverTarget(after, clicked)).toEqual([])
    })
    await test.step("a frame has no run view or a blank transcript", () => {
      expect.soft(blankFrames(after, clicked)).toEqual([])
    })
    await test.step("the scroll goes to the top and back", () => {
      expect.soft(scrollResets(after, clicked)).toEqual([])
    })
    await test.step("the layout shifts with no input", () => {
      const quiet = quietShifts(shifts, clicked)
      expect.soft(sum(quiet), JSON.stringify(quiet)).toBeLessThan(shiftLimit)
    })
  })
}

test("a queued steer leaves the transcript and the composer in place", async ({
  page,
}) => {
  await page.addInitScript(watchPage)
  const runId = await startRun(page, "echo", heldSteerInput)
  await page.goto(`/runs/${runId}`)
  const view = page.locator("[data-slot=run-view]")
  await expect(view).toHaveAttribute("data-run-state", "running")
  // live-run thinks for about 2s, then runs its first command. A steer in
  // that command waits for the next model call, and the agent reads it with
  // no click. That call held until the gate opens: the first command fails
  // at once, and on a busy machine the agent read the steer before the page
  // showed it in the queue.
  // An ended call goes into a closed fold, so only the live one shows.
  await expect(
    page
      .getByLabel("Run transcript")
      .locator("[data-slot=step]:visible")
      .first(),
  ).toBeVisible()
  const field = page.getByRole("textbox", { name: "Steer the run" })
  await field.fill("Please also check the edge case.")
  await mark(page, "steer")
  await field.press("Enter")
  const queued = page.locator("[data-slot=queued-steer]")
  await expect(queued).toBeVisible()
  await writeFile(gatePath(runId), "")
  // The agent reads the steer at its next step, and the queue goes with no
  // click.
  await expect(queued).toHaveCount(0)
  await mark(page, "read")
  await expect(view).not.toHaveAttribute("data-run-state", "running", {
    timeout: 20_000,
  })
  const { frames, shifts, marks } = await recorded(page)
  // The end of the run belongs to the guard of e2e/end-of-run.spec.ts, so
  // the window ends with the last live frame.
  const end =
    frames.findLast((frame) => frame.state === "running")?.at ?? Infinity
  const steered = marks.steer ?? 0
  await test.step("the layout shifts with no input", () => {
    const quiet = quietShifts(shifts, steered, end)
    expect.soft(sum(quiet), JSON.stringify(quiet)).toBeLessThan(shiftLimit)
  })
  await test.step("the queue covers the last message", () => {
    // The spacer grows with the queue. A scroll that follows it a frame late
    // leaves the last message under the queue for that frame.
    expect
      .soft(
        frames
          .filter(
            (frame) =>
              frame.at >= steered &&
              frame.at < end &&
              frame.cover !== null &&
              frame.cover > 0,
          )
          .map(
            (frame) =>
              `at ${ms(frame.at - steered)}, the queue covers ${frame.cover}px of the last message`,
          ),
      )
      .toEqual([])
  })
})

/** The element takes a click at its middle: nothing lies over it. */
async function onTop(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const top = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    )
    return top !== null && element.contains(top)
  })
}

for (const viewport of [
  { width: 390, height: 480 },
  { width: 1280, height: 420 },
]) {
  test(`a queued note leaves the pinned bar and the Latest pill in reach at ${viewport.width}px`, async ({
    page,
  }) => {
    // The queue lies over the end of the transcript. It covered the pinned
    // bar, which sits just above the composer, so the bar could not be
    // clicked while a note waited.
    await page.setViewportSize(viewport)
    const runId = await startRun(page, "ask-agent", "two")
    await page.goto(`/runs/${runId}`)
    const view = page.locator("[data-slot=run-view]")
    await expect(view).toHaveAttribute("data-run-state", "waiting")
    // The answer to the mail leaves the note card open above the end. At
    // the end, the bar stands in for its buttons.
    const cards = page.locator("[data-slot=approval-card]")
    await cards.nth(1).getByRole("button", { name: "Approve" }).click()
    await expect(cards.nth(1)).toHaveAttribute(
      "data-approval-state",
      "approved",
    )
    // The owner scrolls to the end, past the buttons of the note card.
    await page
      .getByLabel("Run transcript")
      .evaluate((transcript) =>
        transcript
          .closest("[data-slot=message-scroller-viewport]")
          ?.scrollTo({ top: 1e6 }),
      )
    const bar = page.locator("[data-slot=pinned-bar]")
    await expect(bar).toBeVisible()
    const field = page.getByRole("textbox", { name: "Note for your answer" })
    await field.fill("Use the trip folder.")
    await field.press("Enter")
    await expect(page.locator("[data-slot=queued-note]")).toBeVisible()
    await expect(bar).toBeInViewport({ ratio: 1 })
    expect(await onTop(bar), "the bar is under another element").toBe(true)
    // The bar brings the buttons back, clear of the queue. Read where the
    // smooth scroll ends: on the way the buttons pass a spot clear of the
    // queue, so a poll passed while the scroll ended with them under it.
    // The listener goes on before the click, so the end cannot come first.
    // As the queue grows, it keeps a view at the end there, so a scroll that
    // ends at the end of the transcript is not the jump.
    const scrolled = await page
      .locator("[data-slot=message-scroller-viewport]")
      .evaluateHandle((viewport) => ({
        end: new Promise<void>((resolve) =>
          viewport.addEventListener("scrollend", () => {
            const below =
              viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight
            if (below > 1) resolve()
          }),
        ),
      }))
    await bar.click()
    await expect(bar).toHaveCount(0)
    await scrolled.evaluate((handle) =>
      Promise.race([
        handle.end,
        new Promise((_, reject) =>
          setTimeout(
            () => reject(new Error("the jump of the bar did not scroll")),
            5000,
          ),
        ),
      ]),
    )
    const approve = cards.nth(0).getByRole("button", { name: "Approve" })
    expect(await onTop(approve), "the queue covers the buttons").toBe(true)
    // The buttons are away from the end, so the Latest pill shows in the
    // fade, above the queue that lies over the end of the transcript.
    const latest = page.getByRole("button", { name: "Latest" })
    await expect(latest).toBeVisible()
    await expect
      .poll(() => onTop(latest), {
        message: "the queue covers the Latest pill",
      })
      .toBe(true)
    // On a phone the pill is in the column of Deny, and it covered the
    // button. The buttons land above the pill. The step compares the boxes
    // on purpose: the pill covered only the top 12px of Deny, so a check at
    // the center of the button passed.
    const pill = await latest.boundingBox()
    const deny = await cards
      .nth(0)
      .getByRole("button", { name: "Deny" })
      .boundingBox()
    expect(
      pill !== null &&
        deny !== null &&
        (pill.y >= deny.y + deny.height ||
          deny.y >= pill.y + pill.height ||
          pill.x >= deny.x + deny.width ||
          deny.x >= pill.x + pill.width),
      "the Latest pill covers Deny",
    ).toBe(true)
    // The owner scrolls up until the buttons sit under the queue: in the
    // frame of the transcript, but hidden. The bar comes back.
    await approve.evaluate((button) => {
      const viewport = button.closest("[data-slot=message-scroller-viewport]")
      if (viewport === null) return
      const overlay = getComputedStyle(viewport).getPropertyValue(
        "--conversation-overlay",
      )
      const queueTop =
        viewport.getBoundingClientRect().bottom - Number.parseFloat(overlay)
      viewport.scrollBy({
        top: button.getBoundingClientRect().top - queueTop - 4,
      })
    })
    expect(await onTop(approve), "the queue is not over the buttons").toBe(
      false,
    )
    await expect(bar).toBeVisible()
  })
}
