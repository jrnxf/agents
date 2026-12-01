import { expect, test, type APIRequestContext } from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

type Stored = { seq: number; type: string; id?: string; step?: number }

// The stored events of an ended run: the event stream replays them, sends
// `end` and closes.
async function storedEvents(
  request: APIRequestContext,
  runId: string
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
    page.getByRole("button", { name: "Cancel the run" })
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
    (event) => event.type === "steer.read" && event.id === steer?.id
  )
  expect(read).toBeDefined()
  const readSeq = read?.seq ?? 0
  const before = events
    .filter((event) => event.type === "step.start" && event.seq < readSeq)
    .at(-1)?.step
  const after = events.find(
    (event) => event.type === "step.start" && event.seq > readSeq
  )?.step
  expect(before).toBeDefined()
  expect(after).toBe((before ?? 0) + 1)

  // The early steps of the ended run are in the fold. Open each step. The
  // transcript scrolls while the fold opens, so a mouse click on the button
  // under it can miss. A key press does not.
  await transcript.getByText(/^Steps 1 to \d+$/).click()
  await transcript
    .getByRole("button", { name: "Show each step" })
    .press("Enter")
  await expect(transcript.getByText(/^Steps 1 to \d+$/)).toHaveCount(0)
  const neighbours = await transcript.evaluate((root, text) => {
    const items = [
      ...root.querySelectorAll("[data-slot=message-scroller-item]"),
    ]
    const at = items.findIndex((item) => item.textContent?.includes(text))
    const stepOf = (index: number) =>
      items[index]
        ?.querySelector("[data-slot=step]")
        ?.getAttribute("data-step") ?? null
    return { before: stepOf(at - 1), after: stepOf(at + 1) }
  }, "Skip the blogs.")
  expect(neighbours).toEqual({
    before: String(before),
    after: String(after),
  })
})
