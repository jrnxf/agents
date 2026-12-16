import { expect, test } from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

// The fake service plays one recording for each run, whatever the agent and
// the input are. The run ends after about 15 s.
const runUrl =
  /\/threads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

test("a manual start opens the live run and it streams to Success", async ({
  page,
}) => {
  test.setTimeout(45_000)
  // The app opens on the new thread page, with the start form on it.
  await page.goto("/")
  const form = page.locator("[data-slot=start-page-form]")
  await expect(form).toBeVisible()
  // The form opens on the first agent.
  await expect(form.getByRole("radio").first()).toBeChecked()
  await form.getByRole("radio", { name: /echo/ }).click()
  // The agent says how its run pays.
  await expect(form).toContainText("Pays with API credits")
  const input = form.getByLabel("Note name")
  await input.fill("calendar")
  await form.getByRole("button", { name: /Start run/ }).click()

  await expect(page).toHaveURL(runUrl)
  const view = page.locator("[data-slot=run-view]")
  await expect(view).toHaveAttribute("data-run-state", "running")
  await expect(view).toHaveAttribute("data-run-state", "succeeded", {
    timeout: 30_000,
  })
  await expect(page.locator("[data-slot=run-facts]")).toContainText("Finished")
})
