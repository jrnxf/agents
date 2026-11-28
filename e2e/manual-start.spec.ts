import { expect, test } from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

// The fake service plays one recording for each run, whatever the agent and
// the input are. The run ends after about 15 s.
const runUrl =
  /\/runs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

test("a manual start opens the live run and it streams to Passed", async ({
  page,
}) => {
  test.setTimeout(45_000)
  await page.goto("/")
  await page
    .locator("aside")
    .getByRole("button", { name: "Start a run" })
    .click()

  const dialog = page.locator("[data-slot=start-dialog]")
  await expect(dialog).toBeVisible()
  // The sidebar opens the dialog on the first agent. The focus on the input
  // at the open is in the test of the Agent screen, which picks echo.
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
  await expect(
    page.locator("[data-slot=run-header]").getByText("Passed")
  ).toBeVisible()
})

test("a bad input shows the error at the field and starts no run", async ({
  page,
  request,
}) => {
  await page.goto("/")
  await page
    .locator("aside")
    .getByRole("button", { name: "Start a run" })
    .click()
  const dialog = page.locator("[data-slot=start-dialog]")
  await dialog.getByRole("radio", { name: /echo/ }).click()
  const input = dialog.getByLabel("Note name")

  // The input is required. Enter on the empty field sends it, and the
  // service refuses it.
  await expect(input).not.toHaveAttribute("aria-invalid", "true")
  await input.press("Enter")
  const error = dialog.getByRole("alert")
  await expect(error).toContainText('The input "Note name" is required.')
  await expect(input).toHaveAttribute("aria-invalid", "true")
  const describedBy = await input.getAttribute("aria-describedby")
  expect(describedBy).toBeTruthy()
  await expect(page.locator(`[id="${describedBy}"]`)).toContainText("required")
  await expect(page).not.toHaveURL(runUrl)
  await expect(dialog).toBeVisible()

  // The error goes when the owner types again.
  await input.fill("calendar")
  await expect(error).toHaveCount(0)

  // No run exists without an input: the refusal started nothing.
  const response = await request.get("/api/agents/echo/runs?limit=200")
  const { runs } = (await response.json()) as {
    runs: { input: string | null }[]
  }
  expect(runs.filter((run) => run.input === null)).toEqual([])
})

test("the dialog from the Agent screen has the agent picked, and Escape closes it", async ({
  page,
}) => {
  await page.goto("/agents/echo")
  await expect(page.locator("[data-screen=agent]")).toBeVisible()
  // The plus button of the sidebar is the one start button. On the page of
  // an agent it opens the dialog on that agent.
  await page
    .locator("aside")
    .getByRole("button", { name: "Start a run" })
    .click()
  const dialog = page.locator("[data-slot=start-dialog]")
  await expect(dialog.getByRole("radio", { name: /echo/ })).toBeChecked()
  await expect(dialog.getByLabel("Note name")).toBeFocused()

  // An agent with no manual trigger is not offered. A placeholder shows,
  // disabled, and cannot be picked.
  await expect(
    dialog.getByRole("radio", { name: /webhook-agent/ })
  ).toHaveCount(0)
  const placeholder = dialog.getByRole("radio", {
    name: /fixture-placeholder/,
  })
  await expect(placeholder).toBeDisabled()
  await expect(placeholder).toContainText("Not set up yet")
  await placeholder.click({ force: true })
  await expect(dialog.getByRole("radio", { name: /echo/ })).toBeChecked()
  await expect(placeholder).not.toBeChecked()

  // A manual trigger with no input shows no field.
  await dialog.getByRole("radio", { name: /fixture-agent/ }).click()
  await expect(dialog.getByRole("textbox")).toHaveCount(0)

  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/\/agents\/echo$/)
})

test("a refusal for an agent with no input field shows in the dialog", async ({
  page,
}) => {
  await page.route("**/api/runs", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            error: { code: "bad_request", message: "The service refused it." },
          }),
        })
      : route.continue()
  )
  await page.goto("/")
  await page
    .locator("aside")
    .getByRole("button", { name: "Start a run" })
    .click()
  const dialog = page.locator("[data-slot=start-dialog]")
  await dialog.getByRole("radio", { name: /fixture-agent/ }).click()
  await expect(dialog.getByRole("textbox")).toHaveCount(0)
  await dialog.getByRole("button", { name: /Start run/ }).click()

  await expect(dialog.getByRole("alert")).toContainText(
    "The service refused it."
  )
  await expect(dialog).toBeVisible()
  await expect(page).not.toHaveURL(runUrl)
})
