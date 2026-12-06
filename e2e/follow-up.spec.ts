import { expect, test } from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// The pr-agent of scripts/fake-service.ts opens pull request 7 in its first
// run. Its follow-up plays a plain text answer.
test("a message after the pull request continues the session in the same chat", async ({
  page,
  request,
}) => {
  const started = await request.post("/api/runs", {
    data: { agentId: "pr-agent" },
    headers: { origin },
  })
  expect(started.status()).toBe(201)
  const { run } = (await started.json()) as { run: { id: string } }

  await page.goto(`/runs/${run.id}`)
  const view = page.locator("[data-slot=run-view]")
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  const card = page.locator("[data-slot=pr-card]")
  await expect(card).toHaveCount(1)
  await expect(card).toContainText("#7")

  const message = "Add a test for the packing list."
  await page.getByLabel("Message the agent").fill(message)
  await page.getByRole("button", { name: "Send" }).click()

  // The follow-up is a new run, and the screen opens it.
  await expect(page).not.toHaveURL(new RegExp(`/runs/${run.id}$`))
  await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/)
  await expect(view).toHaveAttribute("data-run-state", "succeeded")

  // The chat keeps one card of the same pull request, and the message of
  // the owner shows below it, under the marker of the follow-up.
  await expect(card).toHaveCount(1)
  await expect(card).toContainText("#7")
  const marker = page.getByText(/continues run #\d+/)
  await expect(marker).toBeVisible()
  const text = page.getByText(message)
  await expect(text).toBeVisible()
  const [cardBox, markerBox, textBox] = await Promise.all([
    card.boundingBox(),
    marker.boundingBox(),
    text.boundingBox(),
  ])
  expect(cardBox!.y).toBeLessThan(markerBox!.y)
  expect(markerBox!.y).toBeLessThan(textBox!.y)
})
