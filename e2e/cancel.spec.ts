import { expect, test } from "@playwright/test"

import { sharedState } from "./support/session"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL, storageState: sharedState() })

// The runs of this file play tests/fixtures/sdk/notes-plan.jsonl at a delay.
// Its last text block is the plan. It starts about 8 s after the start.
const planStart = "Here is the plan for the week."

test("the stop button cancels a live run and keeps its text", async ({
  page,
  request,
}) => {
  const response = await request.post("/api/runs", {
    data: { agentId: "echo", input: "plan" },
    headers: { origin: new URL(baseURL ?? "").origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }

  await page.goto(`/runs/${run.id}`)
  const view = page.locator("[data-slot=run-view]")
  // The turn that writes the plan.
  const text = page
    .getByLabel("Run transcript")
    .locator("[data-turn]")
    .filter({ hasText: planStart })
  await expect(view).toHaveAttribute("data-run-state", "running")
  // The text is on its way, so the cancel cuts a block in the middle.
  await expect(text).toBeVisible()

  await page.getByRole("button", { name: "Cancel the run" }).click()

  await expect(view).toHaveAttribute("data-run-state", "cancelled", {
    timeout: 5_000,
  })
  const facts = page.locator("[data-slot=run-facts]")
  await expect(facts).toContainText("Cancelled")
  // The details panel says how the run ended.
  await facts.click()
  await expect(page.locator("[data-slot=run-details]")).toContainText(
    /You cancelled the run/,
  )
  // The partial text stays, and it is not the whole plan.
  await expect(text).toBeVisible()
  await expect(text).not.toHaveText(/five notes\.$/)
  // The run is over: no stop button, no composer.
  await expect(
    page.getByRole("button", { name: "Cancel the run" }),
  ).toHaveCount(0)

  // The stored run says the same after a reload.
  await page.reload()
  await expect(view).toHaveAttribute("data-run-state", "cancelled")
  await expect(text).toBeVisible()
})
