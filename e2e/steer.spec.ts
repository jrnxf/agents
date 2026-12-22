import { expect, test, type APIRequestContext } from "@playwright/test"

import { sharedState } from "./support/session"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL, storageState: sharedState() })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

type Stored = { seq: number; type: string; id?: string; step?: number }

// The stored events of an ended run: the event stream replays them, sends
// `end` and closes.
async function storedEvents(
  request: APIRequestContext,
  runId: string,
): Promise<Stored[]> {
  const response = await request.get(`/api/runs/${runId}/events`)
  expect(response.status()).toBe(200)
  return (await response.text())
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice("data: ".length)) as Stored)
    .filter((event) => typeof event.seq === "number")
}

// The runs of this file play tests/fixtures/sdk/notes-plan.jsonl: several
// model calls with tool calls between them, then the plan.
test("a steer of a live run shows after the step that the model read it at", async ({
  page,
  request,
}) => {
  // The test lasts as long as the recorded run, and a little more.
  test.setTimeout(45_000)
  const response = await request.post("/api/runs", {
    data: { agentId: "echo", input: "plan" },
    headers: { origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }

  await page.goto(`/runs/${run.id}`)
  const view = page.locator("[data-slot=run-view]")
  await expect(view).toHaveAttribute("data-run-state", "running")

  const field = page.getByRole("textbox", { name: "Steer the run" })
  // An empty field gives the stop button. Text gives the send button.
  await expect(
    page.getByRole("button", { name: "Cancel the run" }),
  ).toBeVisible()
  await field.fill("Skip the blogs.")
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()
  await field.press("Enter")
  await expect(field).toHaveValue("")

  const transcript = page.getByLabel("Run transcript")
  await expect(transcript.getByText("Skip the blogs.")).toBeVisible()
  // The recorded run takes 15 s on a free machine, which is the default wait
  // (e2e/support/service.ts). On a busy machine it takes 23 s or more.
  await expect(view).toHaveAttribute("data-run-state", "succeeded", {
    timeout: 30_000,
  })

  // The model read the message after step `before` and before the model
  // call of the next step.
  const events = await storedEvents(request, run.id)
  const steer = events.find((event) => event.type === "steer")
  expect(steer).toBeDefined()
  const read = events.find(
    (event) => event.type === "steer.read" && event.id === steer?.id,
  )
  expect(read).toBeDefined()
  const readSeq = read?.seq ?? 0
  const before = events
    .filter((event) => event.type === "step.start" && event.seq < readSeq)
    .at(-1)?.step
  const after = events.find(
    (event) => event.type === "step.start" && event.seq > readSeq,
  )?.step
  expect(before).toBeDefined()
  expect(after).toBe((before ?? 0) + 1)

  // The message sits between the turn that ends with step `before` and the
  // turn that starts with step `after`. An ended reply shows its summary
  // above its work, so the first step after the message is the lowest one
  // after it, not the first in the page.
  const neighbours = await transcript.evaluate((root, text) => {
    const items = [
      ...root.querySelectorAll("[data-slot=message-scroller-item]"),
    ]
    const at = items.findIndex((item) => item.textContent?.includes(text))
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- evaluate runs this function in the page, so it cannot reach the module
    const steps = (list: Element[], name: string) =>
      list
        .flatMap((item) => [...item.querySelectorAll(`[${name}]`)])
        .map((turn) => Number(turn.getAttribute(name)))
    const before = Math.max(...steps(items.slice(0, at), "data-last-step"))
    const after = Math.min(...steps(items.slice(at + 1), "data-first-step"))
    return { before: String(before), after: String(after) }
  }, "Skip the blogs.")
  expect(neighbours).toEqual({
    before: String(before),
    after: String(after),
  })
})
