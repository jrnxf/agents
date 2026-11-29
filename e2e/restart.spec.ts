import { join } from "node:path"

import { expect, test, type APIRequestContext } from "@playwright/test"

import { startFakeService, type FakeService } from "../scripts/fake-service"
import { delayMs, deltaDelayMs, recording } from "./support/service"

// Criterion 8: every run and every step is still in the UI after a restart.
// A restart stops the shared service of the other tests, so this file starts
// its own service, on its own port and its own database.
let service: FakeService

test.beforeAll(async () => {
  service = await startFakeService({
    recording,
    delayMs,
    deltaDelayMs,
    staticDir: join(import.meta.dirname, "../web/dist"),
  })
})

test.afterAll(async () => {
  await service.stop()
})

async function startRun(request: APIRequestContext): Promise<string> {
  // The service accepts a state change only with its own Origin.
  const response = await request.post(`${service.url}/api/runs`, {
    data: { agentId: "echo", input: "plan" },
    headers: { origin: new URL(service.url).origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  return run.id
}

async function waitForState(
  request: APIRequestContext,
  runId: string,
  state: string
): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await request.get(`${service.url}/api/runs/${runId}`)
        const { run } = (await response.json()) as { run: { state: string } }
        return run.state
      },
      { timeout: 30_000 }
    )
    .toBe(state)
}

test("every run and every step is still in the UI after a restart", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000)
  const runs = await Promise.all([startRun(request), startRun(request)])
  await Promise.all(runs.map((id) => waitForState(request, id, "succeeded")))

  // What the UI shows before the restart: the steps of each run, and the
  // runs in the feed of the agent.
  const before = new Map<string, string[]>()
  for (const id of runs) {
    await page.goto(`${service.url}/runs/${id}`)
    const steps = page.locator("[data-slot=step]")
    await expect(steps.first()).toBeVisible()
    before.set(id, await steps.allInnerTexts())
  }
  expect(before.get(runs[0]!)!.length).toBeGreaterThan(1)

  await service.restart()

  for (const id of runs) {
    await page.goto(`${service.url}/runs/${id}`)
    await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
      "data-run-state",
      "succeeded"
    )
    // The same read as before the restart, so the texts compare as equals.
    await expect
      .poll(() => page.locator("[data-slot=step]").allInnerTexts())
      .toEqual(before.get(id))
  }
  await page.goto(`${service.url}/agents/echo`)
  for (const id of runs) {
    await expect(page.locator(`a[href="/runs/${id}"]`).first()).toBeVisible()
  }
})
