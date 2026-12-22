import { expect, test, type APIRequestContext } from "@playwright/test"

import { liveRunInput } from "../scripts/fake-service"
import {
  fallingNumbers,
  liveWindow,
  rowLives,
  shortStates,
} from "./support/live-checks"
import { watchLiveStates, type Frame } from "./support/live-frames"
import { sharedState } from "./support/session"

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
test.use({ baseURL, storageState: sharedState() })

// With liveRunInput the echo agent plays tests/fixtures/sdk/live-run.jsonl:
// it thinks for about 2s, runs a command that fails at once, writes and runs
// a slower command, and answers. Its recording holds the spend lines of the
// model proxy, so the spend drops between two model requests, as it does in a
// sandbox run.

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
  // The newest call keeps its line, and the call before it folds when the
  // next one shows (owner decision 2026-12-14), unless a line of the model
  // or a thought with text follows it: that call keeps its line for good
  // (owner decision 2026-12-15). So two call lines with no line of the model
  // and no thought with text between them never show at once. The bug: the finished call kept its line next to the
  // running one until that one ended, so lines came and went on each call.
  await test.step("two call lines show at once", () => {
    const pairs = frames.flatMap((frame) =>
      frame.state === "running" ? frame.pairs : [],
    )
    expect.soft([...new Set(pairs)]).toEqual([])
  })
})
