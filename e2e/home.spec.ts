import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

const runUrl =
  /\/runs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

async function startRun(
  request: APIRequestContext,
  agentId: string,
  input?: string
): Promise<string> {
  const response = await request.post("/api/runs", {
    data: { agentId, ...(input === undefined ? {} : { input }) },
    headers: { origin: new URL(baseURL ?? "").origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  return run.id
}

async function cancelRun(request: APIRequestContext, runId: string) {
  await request.post(`/api/runs/${runId}/cancel`, {
    headers: { origin: new URL(baseURL ?? "").origin },
  })
}

/** The chord of the command menu, as the Search row names it. */
async function menuChord(page: Page): Promise<string> {
  const label = await page
    .locator("aside [data-slot=search-row] kbd")
    .innerText()
  expect(["⌘K", "Ctrl K"]).toContain(label)
  return label === "⌘K" ? "Meta+k" : "Control+k"
}

test("a waiting run shows on Home with Review, and the count of the sidebar matches", async ({
  page,
  request,
}) => {
  // ask-agent asks before it saves a note, so its run waits.
  const waiting = await startRun(request, "ask-agent")
  try {
    await page.goto("/")
    const now = page.locator("[data-section=now]")
    const waitingRow = now.locator(`[data-run="${waiting}"]`)
    await expect(waitingRow).toHaveAttribute("data-state", "waiting")
    await expect(waitingRow).toContainText("Review")

    // The count of waiting runs on the Home row of the sidebar is the number
    // of waiting rows. Other tests add waiting runs, so both are read at one
    // moment.
    await expect(
      page.locator("aside [data-nav=home] [data-slot=waiting-count]")
    ).toBeVisible()
    await expect
      .poll(() =>
        page.locator("body").evaluate((body) => {
          const rows = body.querySelectorAll(
            "[data-section=now] [data-state=waiting]"
          ).length
          const text =
            body.querySelector(
              "aside [data-nav=home] [data-slot=waiting-count]"
            )?.textContent ?? ""
          return text === `${rows} ${rows === 1 ? "waits" : "wait"}`
        })
      )
      .toBe(true)
    // The agent of the waiting run shows its state in the sidebar.
    await expect(page.locator("aside [data-nav=ask-agent]")).toHaveAttribute(
      "data-live",
      "waiting"
    )

    // A row of the Now list opens its run.
    await waitingRow.click()
    await expect(page).toHaveURL(new RegExp(`/runs/${waiting}$`))
  } finally {
    await cancelRun(request, waiting)
  }
})

test("the plus button and the N key open the start dialog, on the agent of the page", async ({
  page,
}) => {
  await page.goto("/")
  const plus = page.locator("aside [data-slot=start-button]")
  const dialog = page.locator("[data-slot=start-dialog]")

  await plus.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()

  // N does the same. The key adds no letter to the field of the dialog.
  await page.locator("[data-screen=home] h3").click()
  await page.keyboard.press("n")
  await expect(dialog).toBeVisible()
  await dialog.getByRole("radio", { name: /echo/ }).click()
  const field = dialog.getByLabel("Note name")
  await expect(field).toHaveValue("")

  // In a field, N is a letter. With a dialog open, it opens no second one.
  await field.press("n")
  await expect(field).toHaveValue("n")
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()

  // In the search field of the command menu, N is a letter too.
  await page.locator("aside [data-slot=search-row]").click()
  const menu = page.locator("[data-slot=command-menu]")
  await expect(menu).toBeVisible()
  await page.keyboard.press("n")
  await expect(menu.getByRole("combobox")).toHaveValue("n")
  await expect(dialog).toBeHidden()
  await page.keyboard.press("Escape")
  await expect(menu).toBeHidden()

  // A modifier makes it another key.
  await page.keyboard.press("Alt+n")
  await expect(dialog).toBeHidden()

  // On the page of an agent, N opens the dialog on that agent.
  await page.goto("/agents/echo")
  await expect(page.locator("[data-screen=agent]")).toBeVisible()
  await page.keyboard.press("n")
  await expect(dialog.getByRole("radio", { name: /echo/ })).toBeChecked()
  await expect(dialog.getByLabel("Note name")).toBeFocused()
  await expect(dialog.getByLabel("Note name")).toHaveValue("")
})

test("the command menu goes to a screen, starts a run and opens a recent run", async ({
  page,
  request,
}) => {
  // A run exists, so the group of recent runs has an entry.
  await startRun(request, "echo", "menu")
  await page.goto("/")
  const chord = await menuChord(page)
  const menu = page.locator("[data-slot=command-menu]")
  const dialog = page.locator("[data-slot=start-dialog]")
  const input = menu.getByRole("combobox")

  await page.keyboard.press(chord)
  await expect(menu).toBeVisible()
  await expect(input).toBeFocused()

  // The text filters the entries, and Enter goes to the marked screen and
  // closes the menu.
  await input.fill("sched")
  await expect(menu.locator("[data-item='go:schedule']")).toHaveAttribute(
    "data-highlighted",
    ""
  )
  await page.keyboard.press("Enter")
  await expect(menu).toBeHidden()
  await expect(page).toHaveURL(/\/schedule$/)

  // The Search row opens the menu too. A start entry opens the dialog on
  // its agent.
  await page.locator("aside [data-slot=search-row]").click()
  await expect(menu).toBeVisible()
  await expect(input).toHaveValue("")
  await menu.locator("[data-item='start:echo']").click()
  await expect(menu).toBeHidden()
  await expect(dialog.getByRole("radio", { name: /echo/ })).toBeChecked()
  // The menu does not open over the start dialog.
  await page.keyboard.press(chord)
  await expect(dialog).toBeVisible()
  await expect(menu).toBeHidden()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()

  // The chord closes an open menu. A recent run opens its run view.
  await page.keyboard.press(chord)
  await expect(menu).toBeVisible()
  await page.keyboard.press(chord)
  await expect(menu).toBeHidden()
  await page.keyboard.press(chord)
  await menu.locator("[data-item^='run:']").first().click()
  await expect(page).toHaveURL(runUrl)
  await expect(page.locator("[data-slot=run-view]")).toBeVisible()
})

test("on a phone the sidebar is a sheet that opens, leads on and closes", async ({
  page,
  request,
}) => {
  const runId = await startRun(request, "echo", "phone")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/runs/${runId}`)
  await expect(page.locator("[data-slot=run-view]")).toBeVisible()

  // No sidebar beside the run.
  await expect(page.locator("aside")).toBeHidden()

  // The menu button opens the sidebar in a sheet.
  const sheet = page.locator("[data-slot=sidebar-sheet]")
  const menuButton = page.getByRole("button", { name: "Open the menu" })
  await expect(sheet).toHaveCount(0)
  await menuButton.click()
  await expect(sheet).toBeVisible()
  await expect(sheet.locator("[data-slot=start-button]")).toBeVisible()
  await expect(sheet.locator("[data-slot=search-row]")).toBeVisible()
  await expect(sheet.locator("[data-nav=echo]")).toHaveAttribute(
    "data-active",
    "true"
  )
  await expect(sheet.locator("nav[aria-label=Screens] [data-nav]")).toHaveCount(
    5
  )

  // A link goes to its screen and closes the sheet.
  await sheet.locator("[data-nav=home]").click()
  await expect(page).toHaveURL(/\/$/)
  await expect(sheet).toBeHidden()
  const home = page.locator("[data-screen=home]")
  await expect(home.getByRole("heading", { name: "Home" })).toBeVisible()

  // The plus button of the sheet closes it and opens the dialog.
  await menuButton.click()
  await sheet.locator("[data-slot=start-button]").click()
  await expect(page.locator("[data-slot=start-dialog]")).toBeVisible()
  await expect(sheet).toBeHidden()
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-slot=start-dialog]")).toBeHidden()

  // Escape closes the sheet.
  await menuButton.click()
  await expect(sheet).toBeVisible()
  // The focus lands on the plus button, and its tooltip may open. Escape
  // closes the tooltip first and the sheet next, so it is pressed until the
  // sheet is gone.
  await expect(async () => {
    await page.keyboard.press("Escape")
    await expect(sheet).toBeHidden({ timeout: 500 })
  }).toPass()
})
