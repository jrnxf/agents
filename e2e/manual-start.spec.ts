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
  await page.goto("/")
  // Home shows the dashboard view. The "New thread" row is in the threads.
  const sidebar = page.locator("aside")
  await sidebar.getByRole("link", { name: "Threads" }).click()
  await sidebar.getByRole("button", { name: "New thread" }).click()

  const dialog = page.locator("[data-slot=start-dialog]")
  await expect(dialog).toBeVisible()
  // The sidebar opens the dialog on the first agent.
  await expect(dialog.getByRole("radio").first()).toBeChecked()
  await dialog.getByRole("radio", { name: /echo/ }).click()
  // The agent says how its run pays.
  await expect(dialog).toContainText("Pays with API credits")
  const input = dialog.getByLabel("Note name")
  await input.fill("calendar")
  await dialog.getByRole("button", { name: /Start run/ }).click()

  await expect(page).toHaveURL(runUrl)
  await expect(dialog).toBeHidden()
  const view = page.locator("[data-slot=run-view]")
  await expect(view).toHaveAttribute("data-run-state", "running")
  await expect(view).toHaveAttribute("data-run-state", "succeeded", {
    timeout: 30_000,
  })
  await expect(page.locator("[data-slot=run-facts]")).toContainText("Finished")
})
