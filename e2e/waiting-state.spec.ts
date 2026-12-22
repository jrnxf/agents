import { expect, test, type APIRequestContext } from "@playwright/test"

import { grows } from "./support/live-checks"
import { sharedState } from "./support/session"

// The guard of the waiting state (live run stability, wave 4). When a run
// starts to wait for the owner, and when the owner answers, the page must go
// to its new state in one step. On main the header said "Running" for 67ms
// before "Waiting", the composer asked to steer before it asked for a note,
// the call row showed no status for 17-33ms after the answer, the rows
// jumped 81px down when the card went, and the cost popped in late and moved
// the facts after it.
//
// The bug it guards: around an approval, the run page flashes a state for a
// frame or two, or the rows jump, so the owner reads a state that was never
// true. A deny of a budget approval ends the run, so the page must not say
// "Running" on the way to "Cancelled".
// Value score (docs/testing.md): 70. Approve and deny are core controls of a
// run, and no unit test sees what the page paints frame by frame. The phone
// runs score 65: the phone has its own layout, and only there the rows
// jumped 1.4s after the card went, a bug that the desktop runs missed.
// e2e/live-states.spec.ts plays only live-run, which has no approval.

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL, storageState: sharedState() })

// A short window, so the card at the end of the transcript scrolls it. The
// phone has its own layout: there the kept height let go 1.4s after the card
// went, and the rows jumped then.
const widths = [
  { name: "desktop", use: { viewport: { width: 1280, height: 460 } } },
  {
    name: "phone",
    use: {
      viewport: { width: 390, height: 560 },
      hasTouch: true,
      isMobile: true,
    },
  },
] as const

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// An eye fixation in reading lasts about 200-250ms (spec 2.4). A state that
// shows for less cannot be read.
const fixationMs = 200

/** One painted frame of the parts that change around an approval. */
type Frame = {
  at: number
  /** data-run-state of the run view. */
  state: string | null
  /** The state word of the header: "Running", "Waiting". */
  head: string | null
  /** The header shows a cost. */
  cost: boolean
  /** The placeholder of the composer. */
  placeholder: string | null
  /** An approval card shows. */
  card: boolean
  /** Each visible call row: its step, its text and its status part. */
  rows: { step: string; text: string; status: string }[]
  /** How far the transcript is scrolled. */
  scroll: number | null
}

// Runs in the page before its own scripts. A MutationObserver marks the page
// as changed, and the next animation frame reads it, so each entry is a
// frame that the browser painted. As in e2e/live-states.spec.ts.
function watchWaitingState(): void {
  const frames: Frame[] = []
  Reflect.set(window, "waitFrames", frames)
  let changed = true
  let last = ""
  // The page gets only the source of this function, so its helpers live
  // inside it.
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const words = (text: string) => text.replaceAll(/\s+/g, " ").trim()
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const visible = (element: Element) =>
    element.checkVisibility({ visibilityProperty: true }) &&
    element.closest("[data-slot=collapsible-content][data-closed]") === null
  const read = (at: number): Frame => {
    const view = document.querySelector<HTMLElement>("[data-slot=run-view]")
    const facts = document.querySelector("[data-slot=run-facts]")
    const cost = facts?.querySelector("[data-slot=run-cost]") ?? null
    const field = document.querySelector<HTMLTextAreaElement>(
      "[data-slot=composer-area] textarea",
    )
    const transcript = document.querySelector<HTMLElement>(
      '[aria-label="Run transcript"]',
    )
    const rows: Frame["rows"] = []
    for (const row of transcript?.querySelectorAll<HTMLElement>(
      "[data-slot=step]",
    ) ?? []) {
      if (!visible(row)) continue
      rows.push({
        step: row.dataset.step ?? "",
        text: words(row.textContent ?? ""),
        status: words(
          row.querySelector("[data-slot=step-result]")?.textContent ?? "",
        ),
      })
    }
    return {
      at,
      state: view?.dataset.runState ?? null,
      head: facts?.querySelector("[data-slot=run-state]")?.textContent ?? null,
      cost: cost !== null,
      placeholder: field?.placeholder ?? null,
      card: [...document.querySelectorAll("[data-slot=approval-card]")].some(
        visible,
      ),
      rows,
      scroll: transcript === null ? null : Math.round(transcript.scrollTop),
    }
  }
  const tick = (at: number) => {
    if (changed) {
      changed = false
      const frame = read(at)
      const key = JSON.stringify({ ...frame, at: 0 })
      if (key !== last) {
        last = key
        frames.push(frame)
      }
    }
    requestAnimationFrame(tick)
  }
  new MutationObserver(() => {
    changed = true
  }).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })
  // A scroll moves the rows with no change to the page.
  document.addEventListener(
    "scroll",
    () => {
      changed = true
    },
    { capture: true },
  )
  requestAnimationFrame(tick)
}

const ms = (value: number) => `${Math.round(value)}ms`

/** A number counts as the same state: a timer that ticks is one state. */
function shape(text: string): string {
  return text.replaceAll(/\d+(?:\.\d+)?/g, "#")
}

type Run = { frames: Frame[]; clickAt: number }

/**
 * The values of one part from the first live frame to the answer: each with
 * the time it showed. A part that changes twice, or shows a value for less
 * than one fixation, flashed.
 */
function beforeAnswer(
  run: Run,
  name: string,
  pick: (frame: Frame) => string | null,
): string[] {
  const { frames, clickAt } = run
  const found: string[] = []
  const live = frames.filter((frame) => frame.state !== null)
  const values: { value: string | null; from: number }[] = []
  for (const frame of live) {
    if (frame.at >= clickAt) break
    const value = pick(frame)
    if (values.at(-1)?.value !== value) values.push({ value, from: frame.at })
  }
  // The first value may have shown before the first frame: on a slow load
  // the page paints late, and its first state ("Queued", or the start of
  // "Running") is true but short. It counts as neither a change nor a flash.
  const counted = values.slice(1)
  if (counted.length > 2) {
    found.push(
      `${name} changed ${counted.length - 1} times before the answer: ${values.map((v) => JSON.stringify(v.value)).join(" -> ")}`,
    )
  }
  for (const [index, { value, from }] of counted.entries()) {
    const next = counted[index + 1]
    if (next !== undefined && next.from - from < fixationMs) {
      found.push(
        `${name} showed ${JSON.stringify(value)} for ${ms(next.from - from)}`,
      )
    }
  }
  return found
}

/** The text of the first call row: the call that waits for the answer. */
function rowOf(frame: Frame): string | null {
  return frame.rows.find((row) => row.step === "1")?.text ?? null
}

/**
 * After the answer: the header, the composer and the call row each change
 * once, in the same frame.
 */
function answerStep(run: Run): string[] {
  const { frames, clickAt } = run
  const after = frames.filter((frame) => frame.at >= clickAt)
  const before = frames.findLast((frame) => frame.at < clickAt)
  if (before === undefined) return ["no frame before the answer"]
  const changeOf = (pick: (frame: Frame) => string | null) =>
    after.find((frame) => pick(frame) !== pick(before))?.at ?? null
  const head = changeOf((frame) => frame.head)
  const placeholder = changeOf((frame) => frame.placeholder)
  const row = changeOf(rowOf)
  if (head === null || placeholder === null || row === null) {
    return [
      `a part did not change after the answer: header ${head}, composer ${placeholder}, row ${row}`,
    ]
  }
  if (head === placeholder && head === row) return []
  return [
    `after the answer the row changed at ${ms(row - clickAt)}, the header at ${ms(head - clickAt)}, the composer at ${ms(placeholder - clickAt)}`,
  ]
}

/**
 * Each state of a call row shows for one fixation, while the run is live.
 * The state that the owner ends with the answer is not counted: the owner
 * chose when it went. A row that the card hid while the owner answered
 * starts a new state when it shows again, so a frame with no status after
 * the answer counts. A row that went and came back with no answer between
 * keeps its state. Text that
 * only grows, with the same status, is not a new state: a call shows its
 * name while the model writes its input, and the input joins it.
 */
function shortRowStates(run: Run): string[] {
  const { frames, clickAt } = run
  const live = frames.filter(
    (frame) => frame.state === "running" || frame.state === "waiting",
  )
  const found: string[] = []
  const shown = new Map<
    string,
    { text: string; status: string; from: number }
  >()
  // The first frame with no row of the step.
  const left = new Map<string, number>()
  for (const frame of live) {
    const steps = new Set(frame.rows.map((row) => row.step))
    for (const step of shown.keys()) {
      if (!steps.has(step) && !left.has(step)) left.set(step, frame.at)
    }
    for (const row of frame.rows) {
      const gone = left.get(row.step)
      left.delete(row.step)
      if (gone !== undefined && gone <= clickAt && clickAt <= frame.at) {
        shown.delete(row.step)
      }
      const current = shown.get(row.step)
      const next = { text: row.text, status: row.status, from: frame.at }
      if (current === undefined) {
        shown.set(row.step, next)
        continue
      }
      if (shape(current.text) === shape(row.text)) continue
      const answered = current.from <= clickAt && clickAt <= frame.at
      const short = frame.at - current.from < fixationMs
      const grown =
        current.status === row.status && grows(current.text, row.text)
      if (!answered && short && !grown) {
        found.push(
          `step ${row.step} showed "${current.text}" for ${ms(frame.at - current.from)}, then "${row.text}"`,
        )
      }
      shown.set(row.step, next)
    }
  }
  return found
}

/**
 * The transcript keeps its scroll from the frame that the approval card goes
 * to the end of the run. A view that got shorter clamped the scroll, and
 * every row moved down. The owner does not scroll in these tests, so only a
 * follow of new content may move it, and that moves it down the page, never
 * up.
 */
function scrollWithCard(run: Run): string[] {
  const found: string[] = []
  const gone = run.frames.findIndex(
    (frame, index) => index > 0 && run.frames[index - 1]?.card && !frame.card,
  )
  if (!run.frames.some((frame) => frame.card))
    return ["no approval card showed"]
  if (gone === -1) return ["the approval card did not go"]
  const start = run.frames[gone - 1]?.at ?? 0
  for (let index = gone; index < run.frames.length; index++) {
    const before = run.frames[index - 1]
    const frame = run.frames[index]
    if (before === undefined || frame === undefined) continue
    if (before.scroll === null || frame.scroll === null) continue
    if (frame.scroll < before.scroll) {
      found.push(
        `the transcript scrolled from ${before.scroll} to ${frame.scroll} at ${ms(frame.at - start)} after the card went`,
      )
    }
  }
  return found
}

/**
 * The cost shows from the first frame of the header, so it never pops in and
 * moves the facts after it.
 */
function costPopsIn(run: Run): string[] {
  const live = run.frames.filter((frame) => frame.head !== null)
  const late = live.findIndex((frame) => frame.cost)
  if (late === 0) return []
  const after = live[late]
  if (late === -1 || after === undefined) return ["the header showed no cost"]
  return [
    `the cost showed ${ms(after.at - (live[0]?.at ?? 0))} after the header`,
  ]
}

/**
 * After the deny of a budget approval the service cancels the run. The
 * header and the composer never say that it runs.
 */
function runsAfterDeny(run: Run): string[] {
  const after = run.frames.filter((frame) => frame.at >= run.clickAt)
  const running = after.find(
    (frame) => frame.head === "Running" || frame.state === "running",
  )
  return running === undefined
    ? []
    : [
        `the header said ${JSON.stringify(running.head)} at ${ms(running.at - run.clickAt)} after the deny`,
      ]
}

type Flow = {
  name: string
  agentId: string
  input?: string
  button: "Approve" | "Deny"
  /** How long the owner reads the card before the answer. */
  readMs: number
  /** The state the run ends in. */
  end: "succeeded" | "cancelled"
}

async function startRun(
  request: APIRequestContext,
  flow: Pick<Flow, "agentId" | "input">,
): Promise<string> {
  // The service accepts a state change only with its own Origin.
  const response = await request.post("/api/runs", {
    data: {
      agentId: flow.agentId,
      ...(flow.input === undefined ? {} : { input: flow.input }),
    },
    headers: { origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  return run.id
}

/**
 * Spends past the budget of budget-agent. Its live check counts the cost of
 * a model request only after the call of that request, so the first run of
 * a new service asks for the call, and each run after it asks the budget.
 */
async function overBudget(request: APIRequestContext): Promise<void> {
  const runId = await startRun(request, { agentId: "budget-agent" })
  await expect
    .poll(async () => {
      const response = await request.get(`/api/runs/${runId}`)
      const { run } = (await response.json()) as { run: { state: string } }
      return run.state
    })
    .toBe("waiting")
  const cancel = await request.post(`/api/runs/${runId}/cancel`, {
    headers: { origin },
  })
  expect(cancel.ok()).toBe(true)
}

// The ask runs play at the pace of the real recording (input "paced").
const flows: Flow[] = [
  {
    name: "approve",
    agentId: "ask-agent",
    input: "paced",
    button: "Approve",
    readMs: 500,
    end: "succeeded",
  },
  {
    name: "deny",
    agentId: "ask-agent",
    input: "paced",
    button: "Deny",
    readMs: 500,
    end: "succeeded",
  },
  // The owner answers as soon as the buttons take a click.
  {
    name: "fast approve",
    agentId: "ask-agent",
    input: "paced",
    button: "Approve",
    readMs: 0,
    end: "succeeded",
  },
  {
    name: "budget deny",
    agentId: "budget-agent",
    button: "Deny",
    readMs: 500,
    end: "cancelled",
  },
]

// The phone runs the flows that go on after the card: a budget deny ends the
// run, and its page has the same layout logic as the desktop one.
const flowsAt = (width: (typeof widths)[number]) =>
  width.name === "phone"
    ? flows.filter((flow) => flow.agentId === "ask-agent")
    : flows

for (const width of widths)
  test.describe(width.name, () => {
    test.use(width.use)
    for (const flow of flowsAt(width)) {
      test(`${flow.name}: the page goes to the waiting state and back in one step`, async ({
        page,
        request,
      }) => {
        await page.addInitScript(watchWaitingState)
        if (flow.agentId === "budget-agent") await overBudget(request)
        const runId = await startRun(request, flow)
        await page.goto(`/runs/${runId}`)
        const view = page.locator("[data-slot=run-view]")
        await expect(view).toHaveAttribute("data-run-state", "waiting")
        const card = page.locator("[data-slot=approval-card]")
        if (flow.agentId === "budget-agent") {
          await expect(card).toContainText("budget")
        }
        const button = card.getByRole("button", {
          name: flow.button,
          exact: true,
        })
        await expect(button).toBeEnabled()
        // The owner reads the card before the answer, as a person does: the
        // card has shown for that long.
        if (flow.readMs > 0) {
          await page.waitForFunction((readMs) => {
            const frames = Reflect.get(window, "waitFrames") as Frame[]
            const shown = frames.find((frame) => frame.card)
            return shown !== undefined && performance.now() - shown.at >= readMs
          }, flow.readMs)
        }
        const clickAt = await page.evaluate(() => performance.now())
        await button.click()
        await expect(view).toHaveAttribute("data-run-state", flow.end)
        const frames = await page.evaluate(
          () => Reflect.get(window, "waitFrames") as Frame[],
        )
        const run: Run = { frames, clickAt }

        await test.step("the header and the composer change once before the answer", () => {
          expect
            .soft([
              ...beforeAnswer(run, "the header", (frame) => frame.head),
              ...beforeAnswer(
                run,
                "the composer",
                (frame) => frame.placeholder,
              ),
            ])
            .toEqual([])
        })
        if (flow.end === "cancelled") {
          await test.step("the page never says that the run runs after the deny", () => {
            expect.soft(runsAfterDeny(run)).toEqual([])
          })
        } else {
          await test.step("the answer changes the header, the composer and the row in one frame", () => {
            expect.soft(answerStep(run)).toEqual([])
          })
          await test.step("no call row state shows for less than one fixation", () => {
            expect.soft(shortRowStates(run)).toEqual([])
          })
        }
        await test.step("the transcript keeps its scroll when the card goes", () => {
          expect.soft(scrollWithCard(run)).toEqual([])
        })
        await test.step("the cost does not pop in", () => {
          expect.soft(costPopsIn(run)).toEqual([])
        })
      })
    }
  })
