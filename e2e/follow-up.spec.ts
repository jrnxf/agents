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
  // :visible, as the new run loads behind the shown one until it can show.
  const view = page.locator("[data-slot=run-view]:visible")
  await expect(view).toHaveAttribute("data-run-state", "succeeded")
  const card = page.locator("[data-slot=pr-card]")
  await expect(card).toHaveCount(1)
  await expect(card).toContainText("#7")

  const message = "Add a test for the packing list."
  await page.getByLabel("Message the agent").fill(message)
  await page.getByRole("button", { name: "Send", exact: true }).click()

  // The follow-up is a new run. The screen opens the thread, whose link is
  // the first run, so it stays the same after each follow-up.
  await expect(page).toHaveURL(new RegExp(`/threads/${run.id}$`))
  await expect(view).not.toHaveAttribute("data-run-id", run.id)
  await expect(view).toHaveAttribute("data-run-state", "succeeded")

  // The chat keeps one card of the same pull request, and the message of
  // the owner shows below it.
  await expect(card).toHaveCount(1)
  await expect(card).toContainText("#7")
  const text = page.getByLabel("Run transcript").getByText(message)
  await expect(text).toBeVisible()
  const below = await text.evaluate((node) => {
    const card = document.querySelector("[data-slot=pr-card]")
    return (
      card !== null &&
      Boolean(
        card.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING,
      )
    )
  })
  expect(below).toBe(true)
})
