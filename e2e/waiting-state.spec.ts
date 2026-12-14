import { expect, test, type APIRequestContext } from "@playwright/test"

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
// true.
// Value score (docs/testing.md): 70. Approve and deny are core controls of a
// run, and no unit test sees what the page paints frame by frame.
// e2e/live-states.spec.ts plays only live-run, which has no approval.

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
// A short window, so the card at the end of the transcript scrolls it.
test.use({ baseURL, viewport: { width: 1280, height: 460 } })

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
  /** The left edge of the fact after the cost: the agent and run number. */
  agentX: number | null
  /** The placeholder of the composer. */
  placeholder: string | null
  /** An approval card shows. */
  card: boolean
  /** Each visible call row: its step, its text and its top edge. */
  rows: { step: string; text: string; y: number }[]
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
    // The agent fact is the last one: the innermost span that ends in "#N".
    const agent = [...(facts?.querySelectorAll("span") ?? [])].findLast(
      (span) => /#\d+$/.test(words(span.textContent ?? "")),
    )
    const field = document.querySelector<HTMLTextAreaElement>(
      "[data-slot=composer-area] textarea",
    )
    const transcript = document.querySelector('[aria-label="Run transcript"]')
    const rows: Frame["rows"] = []
    for (const row of transcript?.querySelectorAll<HTMLElement>(
      "[data-slot=step]",
    ) ?? []) {
      if (!visible(row)) continue
      rows.push({
        step: row.dataset.step ?? "",
        text: words(row.textContent ?? ""),
        y: Math.round(row.getBoundingClientRect().top),
      })
    }
    return {
      at,
      state: view?.dataset.runState ?? null,
      head:
        facts?.querySelector(".font-medium.text-foreground")?.textContent ??
        null,
      cost: cost !== null,
      agentX:
        agent === undefined
          ? null
          : Math.round(agent.getBoundingClientRect().left),
      placeholder: field?.placeholder ?? null,
      card: [...document.querySelectorAll("[data-slot=approval-card]")].some(
        visible,
      ),
      rows,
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
  if (values.length > 2) {
    found.push(
      `${name} changed ${values.length - 1} times before the answer: ${values.map((v) => JSON.stringify(v.value)).join(" -> ")}`,
    )
  }
  for (const [index, { value, from }] of values.entries()) {
    const next = values[index + 1]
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
 * chose when it went.
 */
function shortRowStates(run: Run): string[] {
  const { frames, clickAt } = run
  const live = frames.filter(
    (frame) => frame.state === "running" || frame.state === "waiting",
  )
  const found: string[] = []
  const shown = new Map<string, { text: string; from: number }>()
  for (const frame of live) {
    for (const row of frame.rows) {
      const current = shown.get(row.step)
      if (current === undefined) {
        shown.set(row.step, { text: row.text, from: frame.at })
        continue
      }
      if (shape(current.text) === shape(row.text)) continue
      const answered = current.from <= clickAt && clickAt <= frame.at
      if (!answered && frame.at - current.from < fixationMs) {
        found.push(
          `step ${row.step} showed "${current.text}" for ${ms(frame.at - current.from)}, then "${row.text}"`,
        )
      }
      shown.set(row.step, { text: row.text, from: frame.at })
    }
  }
  return found
}

/** No call row moves in the frame that the approval card goes. */
function rowsMoveWithCard(run: Run): string[] {
  const found: string[] = []
  let seen = false
  for (const [index, frame] of run.frames.entries()) {
    const before = run.frames[index - 1]
    if (before === undefined) continue
    seen ||= frame.card
    if (!(before.card && !frame.card)) continue
    for (const row of frame.rows) {
      const was = before.rows.find((one) => one.step === row.step)
      if (was !== undefined && was.y !== row.y) {
        found.push(
          `step ${row.step} moved ${row.y - was.y}px when the card went`,
        )
      }
    }
  }
  return seen ? found : ["no approval card showed"]
}

/**
 * The cost shows from the first frame of the header, so it never pops in and
 * moves the facts after it.
 */
function costPopsIn(run: Run): string[] {
  const live = run.frames.filter((frame) => frame.head !== null)
  const late = live.findIndex((frame) => frame.cost)
  if (late === 0) return []
  const before = live[late - 1]
  const after = live[late]
  if (late === -1 || before === undefined || after === undefined) {
    return ["the header showed no cost"]
  }
  return [
    `the cost showed ${ms(after.at - (live[0]?.at ?? 0))} after the header, and the agent fact moved from x ${before.agentX} to x ${after.agentX}`,
  ]
}

async function startRun(request: APIRequestContext): Promise<string> {
  // The service accepts a state change only with its own Origin.
  const response = await request.post("/api/runs", {
    data: { agentId: "ask-agent" },
    headers: { origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  return run.id
}

const flows = [
  { name: "approve", button: "Approve", waitMs: 500 },
  { name: "deny", button: "Deny", waitMs: 500 },
  // The owner answers as soon as the buttons take a click.
  { name: "fast approve", button: "Approve", waitMs: 0 },
] as const

for (const flow of flows) {
  test(`${flow.name}: the page goes to the waiting state and back in one step`, async ({
    page,
    request,
  }) => {
    await page.addInitScript(watchWaitingState)
    const runId = await startRun(request)
    await page.goto(`/runs/${runId}`)
    const view = page.locator("[data-slot=run-view]")
    await expect(view).toHaveAttribute("data-run-state", "waiting")
    const button = page
      .locator("[data-slot=approval-card]")
      .getByRole("button", { name: flow.button, exact: true })
    await expect(button).toBeEnabled()
    // The owner reads the card before the answer, as a person does.
    if (flow.waitMs > 0) await page.waitForTimeout(flow.waitMs)
    const clickAt = await page.evaluate(() => performance.now())
    await button.click()
    await expect(view).toHaveAttribute("data-run-state", "succeeded")
    const frames = await page.evaluate(
      () => Reflect.get(window, "waitFrames") as Frame[],
    )
    const run: Run = { frames, clickAt }

    await test.step("the header and the composer change once before the answer", () => {
      expect
        .soft([
          ...beforeAnswer(run, "the header", (frame) => frame.head),
          ...beforeAnswer(run, "the composer", (frame) => frame.placeholder),
        ])
        .toEqual([])
    })
    await test.step("the answer changes the header, the composer and the row in one frame", () => {
      expect.soft(answerStep(run)).toEqual([])
    })
    await test.step("no call row state shows for less than one fixation", () => {
      expect.soft(shortRowStates(run)).toEqual([])
    })
    await test.step("no call row moves when the card goes", () => {
      expect.soft(rowsMoveWithCard(run)).toEqual([])
    })
    await test.step("the cost does not pop in", () => {
      expect.soft(costPopsIn(run)).toEqual([])
    })
  })
}
