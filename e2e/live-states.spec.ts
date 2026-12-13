import { expect, test, type APIRequestContext } from "@playwright/test"

// The guard of docs/specs/live-run-stability (issue 09). Every bug of spec
// 2.1 lived for 17-42ms: a person sees a flash, and a screenshot almost never
// catches it. This test watches each painted frame of the live part of the
// run page and fails when a state shows for less than one eye fixation, or
// when a live number goes down.

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

// With this input the echo agent plays tests/fixtures/sdk/live-run.jsonl
// (liveRunInput in scripts/fake-service.ts): it thinks for about 2s, runs a
// command that fails at once, writes and runs a slower command, and answers.
// Its recording holds the spend lines of the model proxy, so the spend drops
// between two model requests, as it does in a sandbox run.
const liveRunInput = "live-run"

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
  /** Each visible row of the transcript: a call ("step 3") or "thinking". */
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
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the page gets only the source of this function, so its helpers live inside it
  const read = (at: number): Frame => {
    const view = document.querySelector<HTMLElement>("[data-slot=run-view]")
    const facts = document.querySelector("[data-slot=run-facts]")
    const transcript = document.querySelector('[aria-label="Run transcript"]')
    const rows: [string, string][] = []
    const seen = new Set<string>()
    const found =
      transcript?.querySelectorAll<HTMLElement>(
        "[data-slot=step], [data-slot=thinking]",
      ) ?? []
    for (const row of found) {
      // A closed fold keeps its rows in the page, hidden.
      if (!row.checkVisibility()) continue
      const key =
        row.dataset.slot === "step" ? `step ${row.dataset.step}` : "thinking"
      if (seen.has(key)) continue
      seen.add(key)
      rows.push([key, (row.textContent ?? "").replaceAll(/\s+/g, " ").trim()])
    }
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

/** The frames from the first live one to the first one after the end. */
function liveWindow(frames: readonly Frame[]): Frame[] {
  const start = frames.findIndex((frame) => frame.state === "running")
  if (start === -1) return []
  const end = frames.findIndex(
    (frame, index) => index > start && frame.state !== "running",
  )
  return frames.slice(start, end === -1 ? undefined : end + 1)
}

/** A number counts as the same state: a timer that ticks is one state. */
function shape(text: string): string {
  return text.replaceAll(/\d+(?:\.\d+)?/g, "#")
}

/** Append-only text grows in place: the old text is a subsequence of it. */
function grows(from: string, to: string): boolean {
  let at = 0
  for (const char of to) {
    if (at < from.length && char === from[at]) at += 1
  }
  return at === from.length
}

const ms = (value: number) => `${Math.round(value)}ms`

type Shown = { text: string; from: number }
type Life = {
  key: string
  start: number
  /** The row was in the first live frame, so its start is not known. */
  early: boolean
  shown: Shown[]
  end: number | null
}

/** Each visible row from the frame it showed in to the frame it left. */
function rowLives(frames: readonly Frame[]): Life[] {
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
          early: index === 0,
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
    for (const [index, state] of shown.entries()) {
      if (index === 0 && life.early) continue
      const next = shown[index + 1]
      if (next === undefined) {
        // A call ends in its final state. Any other row must not change
        // just before it goes.
        if (end === null || key.startsWith("step") || index === 0) continue
        if (end - state.from < fixationMs) {
          found.push(
            `at ${ms(state.from - zero)}, ${key} showed "${state.text}" for ${ms(end - state.from)}, then went away`,
          )
        }
        continue
      }
      if (grows(state.text, next.text)) continue
      if (next.from - state.from < fixationMs) {
        found.push(
          `at ${ms(state.from - zero)}, ${key} showed "${state.text}" for ${ms(next.from - state.from)}, then "${next.text}"`,
        )
      }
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

/** The header cost or a call timer that went down while the run was live. */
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
    if (!life.key.startsWith("step")) continue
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
  // Expected to fail until the live run stability tasks land: the header
  // cost (issue 01), the call state (02), the live slot (03), the reveal and
  // linger (04), the command stream (05) and the thinking timer (06). The
  // timing tuning (issue 09, step 4) removes this mark.
  test.fail()

  await page.addInitScript(watchLiveStates)
  const runId = await startRun(request)
  await page.goto(`/runs/${runId}`)
  await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
    "data-run-state",
    "succeeded",
  )
  const frames = liveWindow(
    await page.evaluate(() => Reflect.get(window, "liveFrames") as Frame[]),
  )

  // The page must watch the run from before its first call, or the guard
  // sees only the replay of the history.
  const [first] = frames
  expect(first?.rows.map(([key]) => key) ?? null).toEqual(["thinking"])

  const lives = rowLives(frames)
  expect.soft(shortStates(lives, first?.at ?? 0)).toEqual([])
  expect.soft(fallingNumbers(frames, lives)).toEqual([])
})
