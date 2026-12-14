import { expect, test, type APIRequestContext } from "@playwright/test"

import { liveRunInput } from "../scripts/fake-service"

// The guard of docs/specs/live-run-stability (issue 09). Every bug of spec
// 2.1 lived for 17-42ms: a person sees a flash, and a screenshot almost never
// catches it. This test watches each painted frame of the live part of the
// run page and fails when a state shows for less than one eye fixation, or
// when a live number goes down.
//
// The bug it guards: a part of the live run page flashes, jumps back or
// counts down, so a person reads a state that was never true.
// Value score (docs/testing.md): 75. No unit test of one component sees
// these bugs, and each came back as a new symptom before (issue 09).

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

// With liveRunInput the echo agent plays tests/fixtures/sdk/live-run.jsonl:
// it thinks for about 2s, runs a command that fails at once, writes and runs
// a slower command, and answers. Its recording holds the spend lines of the
// model proxy, so the spend drops between two model requests, as it does in a
// sandbox run.

// An eye fixation in reading lasts about 200-250ms (spec 2.4). A state that
// shows for less cannot be read.
const fixationMs = 200

/** One painted frame of the live part of the page. */
type Frame = {
  /** The time of the frame, from requestAnimationFrame. */
  at: number
  /** data-run-state of the run view. */
  state: string | null
  /** The first amount in the facts line of the header: "$0.75". */
  cost: string | null
  /**
   * Each visible part of the live page with its text: a call row ("step 3"),
   * the thinking row ("thinking"), the other text of the transcript
   * ("transcript") and the facts line of the header ("header").
   */
  rows: [key: string, text: string][]
}

// Runs in the page before its own scripts. A MutationObserver marks the page
// as changed, and the next animation frame reads the live part, so each entry
// is a frame that the browser painted. A state that React drew and took back
// before a paint is not in the log, as a person cannot see it either.
function watchLiveStates(): void {
  const frames: Frame[] = []
  Reflect.set(window, "liveFrames", frames)
  let changed = true
  let last = ""
  // The page gets only the source of this function, so its helpers live
  // inside it.
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const words = (text: string) => text.replaceAll(/\s+/g, " ").trim()
  // What a person can see: not hidden, and not in a panel that closes, which
  // counts as gone from the frame its close starts. The text that holds the
  // width of a number is in the page with visibility: hidden.
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- see above
  const visible = (element: Element) =>
    element.checkVisibility({ visibilityProperty: true }) &&
    element.closest("[data-slot=collapsible-content][data-closed]") === null
  const read = (at: number): Frame => {
    const view = document.querySelector<HTMLElement>("[data-slot=run-view]")
    const facts = document.querySelector("[data-slot=run-facts]")
    const transcript = document.querySelector('[aria-label="Run transcript"]')
    const rows: [string, string][] = []
    const seen = new Set<string>()
    const rowSelector = "[data-slot=step], [data-slot=thinking]"
    for (const row of transcript?.querySelectorAll<HTMLElement>(rowSelector) ??
      []) {
      // A closed fold keeps its rows in the page, hidden.
      if (!visible(row)) continue
      const key =
        row.dataset.slot === "step" ? `step ${row.dataset.step}` : "thinking"
      if (seen.has(key)) continue
      seen.add(key)
      rows.push([key, words(row.textContent ?? "")])
    }
    // Every other visible text node of the transcript, in page order.
    const other: string[] = []
    if (transcript !== null) {
      const walker = document.createTreeWalker(transcript, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node !== null;) {
        const parent = node.parentElement
        if (
          parent !== null &&
          parent.closest(rowSelector) === null &&
          visible(parent)
        ) {
          other.push(node.textContent ?? "")
        }
        node = walker.nextNode()
      }
    }
    rows.push(["transcript", words(other.join(" "))])
    if (facts !== null) rows.push(["header", words(facts.textContent ?? "")])
    return {
      at,
      state: view?.dataset.runState ?? null,
      cost: facts?.textContent?.match(/\$\d+(?:\.\d+)?/)?.[0] ?? null,
      rows,
    }
  }
  const tick = (at: number) => {
    if (changed) {
      changed = false
      const frame = read(at)
      const key = JSON.stringify([frame.state, frame.cost, frame.rows])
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
  requestAnimationFrame(tick)
}

/**
 * The frames from the first live one on, and the frame before it. The frames
 * after the end count too: a live state that the end takes back is a flash.
 */
function liveWindow(frames: readonly Frame[]): {
  before: Frame | undefined
  frames: Frame[]
} {
  const start = frames.findIndex((frame) => frame.state === "running")
  if (start === -1) return { before: undefined, frames: [] }
  return { before: frames[start - 1], frames: frames.slice(start) }
}

/** A number counts as the same state: a timer that ticks is one state. */
function shape(text: string): string {
  return text.replaceAll(/\d+(?:\.\d+)?/g, "#")
}

/**
 * Append-only text grows in place: no part of the old text went away, so the
 * old shape is a subsequence of the new one. The text of a call row grows in
 * the middle, as its timer stays at the end.
 */
function grows(text: string, next: string): boolean {
  const from = shape(text)
  let at = 0
  for (const char of shape(next)) {
    if (at < from.length && char === from[at]) at += 1
  }
  return at === from.length
}

const ms = (value: number) => `${Math.round(value)}ms`

type Shown = { text: string; from: number }
type Life = {
  key: string
  start: number
  /**
   * The row was in the frame before the live ones, so its start is not
   * known.
   */
  early: boolean
  shown: Shown[]
  end: number | null
}

/**
 * Each visible row from the frame it showed in to the frame it left.
 * `before` is the frame before the live ones.
 */
function rowLives(frames: readonly Frame[], before: Frame | undefined): Life[] {
  const earlier = new Set(before?.rows.map(([key]) => key) ?? [])
  const lives: Life[] = []
  const open = new Map<string, Life>()
  for (const [index, frame] of frames.entries()) {
    const keys = new Set<string>()
    for (const [key, text] of frame.rows) {
      keys.add(key)
      const life = open.get(key)
      if (life === undefined) {
        const started: Life = {
          key,
          start: frame.at,
          // With no frame before, the page opened on a live run.
          early: index === 0 && (before === undefined || earlier.has(key)),
          shown: [{ text, from: frame.at }],
          end: null,
        }
        open.set(key, started)
        lives.push(started)
        continue
      }
      const current = life.shown.at(-1)
      if (current !== undefined && shape(current.text) !== shape(text)) {
        life.shown.push({ text, from: frame.at })
      }
    }
    for (const [key, life] of open) {
      if (keys.has(key)) continue
      life.end = frame.at
      open.delete(key)
    }
  }
  return lives
}

/**
 * The states that showed for less than one fixation. Two kinds are allowed
 * (issue 09): text that grows in place, and the last state of a call, which
 * is its final state.
 */
function shortStates(lives: readonly Life[], zero: number): string[] {
  const found: string[] = []
  for (const life of lives) {
    const { key, shown, end } = life
    if (end !== null && !life.early && end - life.start < fixationMs) {
      const text = shown.at(-1)?.text ?? ""
      found.push(
        `at ${ms(life.start - zero)}, ${key} showed for ${ms(end - life.start)}: "${text}"`,
      )
      continue
    }
    // A state starts where the text last changed other than by growth, so
    // text that grows in place counts as one state. The start of the first
    // state of a row in the first frame is not known.
    let since = life.start
    let known = !life.early
    for (const [index, state] of shown.entries()) {
      const next = shown[index + 1]
      if (next === undefined) {
        // The last state of a part must show long enough before the part
        // goes. For a call it is its final state. The check of the whole row
        // above covers a row with one state.
        if (end === null || !known || since === life.start) continue
        if (end - since < fixationMs) {
          found.push(
            `at ${ms(since - zero)}, ${key} showed "${state.text}" for ${ms(end - since)}, then went away`,
          )
        }
        continue
      }
      if (grows(state.text, next.text)) continue
      // The text that went away came after the last state that the next
      // text still holds.
      let gone = since
      let goneKnown = known
      for (let held = index - 1; held >= 0; held -= 1) {
        const kept = shown[held]
        const after = shown[held + 1]
        if (kept === undefined || after === undefined) break
        if (after.from <= since) break
        if (grows(kept.text, next.text)) {
          gone = after.from
          goneKnown = true
          break
        }
      }
      if (goneKnown && next.from - gone < fixationMs) {
        found.push(
          `at ${ms(gone - zero)}, ${key} showed "${state.text}" for ${ms(next.from - gone)}, then "${next.text}"`,
        )
      }
      since = next.from
      known = true
    }
  }
  return found
}

function amount(cost: string): number {
  return Number(cost.slice(1))
}

/** The last time in the text of a row, in seconds: "1m 5s", "0.7s". */
function lastTime(text: string): number | null {
  const times = [...text.matchAll(/(?:(\d+)m\s*)?(\d+(?:\.\d+)?)s/g)]
  const time = times.at(-1)
  if (time === undefined) return null
  return Number(time[1] ?? 0) * 60 + Number(time[2])
}

/**
 * The header cost, a call timer or the thinking timer that went down while
 * the run was live.
 */
function fallingNumbers(frames: readonly Frame[], lives: Life[]): string[] {
  const found: string[] = []
  // The run row holds the final cost after the end, so only live frames
  // count.
  const live = frames.filter((frame) => frame.state === "running")
  let cost: string | null = null
  for (const frame of live) {
    if (frame.cost === null) continue
    if (cost !== null && amount(frame.cost) < amount(cost)) {
      found.push(`the cost went from ${cost} to ${frame.cost}`)
    }
    cost = frame.cost
  }
  for (const life of lives) {
    if (!life.key.startsWith("step") && life.key !== "thinking") continue
    let before: { text: string; secs: number } | null = null
    for (const frame of frames) {
      if (frame.at < life.start || (life.end !== null && frame.at >= life.end))
        continue
      const text = frame.rows.find(([key]) => key === life.key)?.[1]
      const secs = text === undefined ? null : lastTime(text)
      if (text === undefined || secs === null) continue
      // One tick of a timer in tenths is 0.1s.
      if (before !== null && secs < before.secs - 0.05) {
        found.push(
          `the timer of ${life.key} went from "${before.text}" to "${text}"`,
        )
      }
      before = { text, secs }
    }
  }
  return found
}

async function startRun(request: APIRequestContext): Promise<string> {
  // The service accepts a state change only with its own Origin.
  const response = await request.post("/api/runs", {
    data: { agentId: "echo", input: liveRunInput },
    headers: { origin: new URL(baseURL ?? "").origin },
  })
  expect(response.status()).toBe(201)
  const body = (await response.json()) as { run: { id: string } }
  return body.run.id
}

test("a live state shows for less than one fixation, or a live number goes down", async ({
  page,
  request,
}) => {
  await page.addInitScript(watchLiveStates)
  const runId = await startRun(request)
  await page.goto(`/runs/${runId}`)
  await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
    "data-run-state",
    "succeeded",
  )
  const { before, frames } = liveWindow(
    await page.evaluate(() => Reflect.get(window, "liveFrames") as Frame[]),
  )
  const lives = rowLives(frames, before)

  // The guard means something only when it saw the whole live run of
  // live-run: from before its first call, through the call of its second
  // request, with a cost.
  const [first] = frames
  const keys = first?.rows.map(([key]) => key) ?? []
  expect(keys.filter((key) => key.startsWith("step"))).toEqual([])
  const sawCommand = frames.some((frame) =>
    frame.rows.some(
      ([key, text]) =>
        key.startsWith("step") && text.includes("bun test src/sum.test.ts"),
    ),
  )
  expect(sawCommand).toBe(true)
  expect(frames.some((frame) => frame.cost !== null)).toBe(true)

  await test.step("a live state shows for less than one fixation", () => {
    expect.soft(shortStates(lives, first?.at ?? 0)).toEqual([])
  })
  await test.step("a live number goes down", () => {
    expect.soft(fallingNumbers(frames, lives)).toEqual([])
  })
})
