import { readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, test, type APIRequestContext } from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

// The runs of this file play tests/fixtures/sdk/notes-plan.jsonl at a delay.
// Its last text block is the plan, written in 35 pieces.
const planStart = "Here is the plan for the week."

function finalText(): string {
  const lines = readFileSync(
    join(import.meta.dirname, "../tests/fixtures/sdk/notes-plan.jsonl"),
    "utf8"
  )
    .split("\n")
    .filter((line) => line !== "")
  let text = ""
  for (const line of lines) {
    const message = JSON.parse(line) as {
      type: string
      event?: {
        type: string
        delta?: { type: string; text?: string }
        content_block?: { type: string }
      }
    }
    if (message.type !== "stream_event") continue
    if (message.event?.type === "content_block_start") text = ""
    if (message.event?.delta?.type === "text_delta") {
      text += message.event.delta.text ?? ""
    }
  }
  return text
}

async function startRun(request: APIRequestContext): Promise<string> {
  // The service accepts a state change only with its own Origin.
  const response = await request.post("/api/runs", {
    data: { agentId: "echo", input: "plan" },
    headers: { origin: new URL(baseURL ?? "").origin },
  })
  expect(response.status()).toBe(201)
  const body = (await response.json()) as { run: { id: string } }
  return body.run.id
}

test("text shows while the model writes it", async ({ page, request }) => {
  const runId = await startRun(request)
  await page.goto(`/runs/${runId}`)
  const text = page.getByText(planStart)
  const view = page.locator("[data-slot=run-view]")

  await expect(text).toBeVisible()
  const first = await text.innerText()
  // A later read is longer and starts with the first one, and the run has
  // not ended yet.
  await expect
    .poll(async () => (await text.innerText()).length)
    .toBeGreaterThan(first.length)
  const second = await text.innerText()
  expect(second.startsWith(first)).toBe(true)
  await expect(view).toHaveAttribute("data-run-state", "running")

  await expect(view).toHaveAttribute("data-run-state", "succeeded", {
    timeout: 25_000,
  })
  await expect(text).toHaveText(finalText())
})

test("a reload in the middle of a turn keeps the transcript", async ({
  page,
  request,
}) => {
  const runId = await startRun(request)
  await page.goto(`/runs/${runId}`)
  const text = page.getByText(planStart)
  const view = page.locator("[data-slot=run-view]")
  const transcript = page.getByLabel("Run transcript")

  await expect(text).toBeVisible()
  const before = await text.innerText()
  await page.reload()

  // The run goes on after the reload.
  await expect(view).toHaveAttribute("data-run-state", "running")
  await expect(text).toBeVisible()
  expect((await text.innerText()).length).toBeGreaterThan(0)
  // The earlier steps come back from the stored events.
  await expect(transcript).toContainText("demo.read_note calendar")
  await expect(transcript).toContainText("I have the five notes.")
  await expect(text).toContainText(before.slice(0, planStart.length))

  await expect(view).toHaveAttribute("data-run-state", "succeeded", {
    timeout: 25_000,
  })
  // Each piece of text shows one time: the full text is exactly the plan.
  await expect(text).toHaveCount(1)
  await expect(text).toHaveText(finalText())
  await expect(transcript.getByText("I have the five notes.")).toHaveCount(1)
})

test("the run page shows the result and Passed after the end", async ({
  page,
  request,
}) => {
  const runId = await startRun(request)
  await page.goto(`/runs/${runId}`)
  const view = page.locator("[data-slot=run-view]")

  await expect(view).toHaveAttribute("data-run-state", "succeeded", {
    timeout: 25_000,
  })
  await expect(
    page.locator("[data-slot=run-header]").getByText("Passed")
  ).toBeVisible()
  await expect(page.getByText(planStart)).toHaveText(finalText())
  await expect(page.getByText("Running", { exact: true })).toHaveCount(0)
})

test("the production build loads with no console error", async ({
  page,
  request,
}) => {
  const problems: string[] = []
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text())
  })
  // A script error such as a use before initialization lands here.
  page.on("pageerror", (error) => problems.push(error.message))

  await page.goto("/")
  await expect(page.getByRole("link", { name: "Usage" })).toBeVisible()

  const runId = await startRun(request)
  await page.goto(`/runs/${runId}`)
  await expect(page.locator("[data-slot=run-view]")).toBeVisible()
  await expect(page.getByLabel("Run transcript")).toContainText("plan")
  expect(problems).toEqual([])
})
