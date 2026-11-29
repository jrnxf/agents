import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test"
import type { ScheduleResponse } from "../platform/http/api-types"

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

// No fixture agent has a schedule, so the answer of GET /api/schedule is
// fixed here: one schedule of fixture-agent, with its next slot at the next
// 07:00 in UTC.
function scheduleBody(): ScheduleResponse {
  const now = new Date()
  const next = new Date(now)
  next.setUTCHours(7, 0, 0, 0)
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1)
  const slot = {
    at: next.toISOString(),
    key: `${next.toISOString().slice(0, 16)}[Etc/UTC]`,
  }
  return {
    now: now.toISOString(),
    schedules: [
      {
        id: "fixture-agent-s0",
        agentId: "fixture-agent",
        cron: "0 7 * * *",
        timeZone: "Etc/UTC",
        words: "At 07:00 (Etc/UTC)",
        catchUp: "1h",
        catchUpMs: 3_600_000,
        paused: false,
        next: { ...slot, skipped: false },
        nextRun: slot,
      },
    ],
    unscheduled: [],
    missed: [],
  }
}

async function serveSchedule(page: Page) {
  await page.route("**/api/schedule", (route) =>
    route.fulfill({ json: scheduleBody() })
  )
}

/** The chord of the command menu, as the Search row names it. */
async function menuChord(page: Page): Promise<string> {
  const label = await page
    .locator("aside [data-slot=search-row] kbd")
    .innerText()
  expect(["⌘K", "Ctrl K"]).toContain(label)
  return label === "⌘K" ? "Meta+k" : "Control+k"
}

test("Home shows the live runs, the agents, and the coming and the last runs", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000)
  await serveSchedule(page)
  // ask-agent asks before it saves a note, so its run waits.
  const waiting = await startRun(request, "ask-agent")
  const passing = await startRun(request, "echo", "home")
  try {
    await page.goto("/")
    const home = page.locator("[data-screen=home]")
    await expect(home.getByRole("heading", { name: "Home" })).toBeVisible()
    for (const name of ["Now", "Agents", "Upcoming and recent"]) {
      await expect(home.getByRole("heading", { name }).first()).toBeVisible()
    }
    // The header has no start button: the plus button of the sidebar starts
    // a run from every screen.
    await expect(home.getByRole("button", { name: "Start a run" })).toHaveCount(
      0
    )

    // Now: the waiting run has Review, a running run has Open.
    const now = page.locator("[data-section=now]")
    const waitingRow = now.locator(`[data-run="${waiting}"]`)
    await expect(waitingRow).toHaveAttribute("data-state", "waiting")
    await expect(waitingRow).toContainText("ask-agent")
    await expect(waitingRow).toContainText("Waiting")
    await expect(waitingRow).toContainText("plan limits")
    await expect(waitingRow).toContainText("Review")
    const liveRow = now.locator(`[data-run="${passing}"]`)
    await expect(liveRow).toContainText(/Running \d+:\d\d/)
    await expect(liveRow).toContainText("Open")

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

    // Agents: the trigger, the next run, the recent runs, the average cost.
    const agents = page.locator("[data-section=agents]")
    for (const column of [
      "Agent",
      "Trigger",
      "Next run",
      "Recent runs",
      "Avg cost",
    ]) {
      await expect(agents.getByText(column, { exact: true })).toBeVisible()
    }
    const scheduled = agents.locator("[data-agent=fixture-agent]")
    await expect(scheduled.locator("[data-cell=trigger]")).toHaveText(
      "At 07:00 (Etc/UTC)"
    )
    await expect(scheduled.locator("[data-cell=next]")).toContainText(
      /(Today|Tomorrow) \d\d:\d\d/
    )
    await expect(scheduled.locator("[data-cell=next]")).toContainText(/in \d+/)
    const hook = agents.locator("[data-agent=webhook-agent]")
    await expect(hook.locator("[data-cell=trigger]")).toHaveText("Webhook")
    await expect(hook.locator("[data-cell=next]")).toContainText(
      "On the next delivery"
    )
    const asking = agents.locator("[data-agent=ask-agent]")
    await expect(asking.locator("[data-cell=trigger]")).toHaveText(
      "Manual start"
    )
    await expect(asking.locator("[data-cell=next]")).toContainText(
      "Waiting for you"
    )
    await expect(asking.locator("[data-cell=recent]")).toContainText("waiting")
    await expect(
      agents.locator("[data-agent=fixture-placeholder]")
    ).toContainText("Not set up yet")

    // Upcoming: the next slot of the schedule.
    const list = page.locator("[data-section=upcoming-recent]")
    const upcoming = list.locator("[data-upcoming=fixture-agent]")
    await expect(upcoming).toContainText("Scheduled")
    await expect(upcoming).toContainText("At 07:00 (Etc/UTC), in ")

    // Recent: the run of echo, once it has passed. Its agent row then has a
    // passed run and a cost.
    const recent = list.locator(`[data-run="${passing}"]`)
    await expect(recent).toContainText("Passed", { timeout: 30_000 })
    await expect(recent).toContainText("echo")
    await expect(liveRow).toHaveCount(0)
    const echo = agents.locator("[data-agent=echo]")
    await expect(echo.locator("[data-cell=recent]")).toContainText("passed")
    await expect(echo.locator("[data-cell=cost]")).toContainText("$")

    // A row of the Now list opens its run.
    await waitingRow.click()
    await expect(page).toHaveURL(new RegExp(`/runs/${waiting}$`))
  } finally {
    await cancelRun(request, waiting)
  }
})

test("the plus button and the N key open the start dialog", async ({
  page,
}) => {
  await page.goto("/")
  const plus = page.locator("aside [data-slot=start-button]")
  const dialog = page.locator("[data-slot=start-dialog]")

  // A 28 px icon button by the logo. The foot of the sidebar has no button.
  const box = await plus.boundingBox()
  expect(box?.width).toBe(28)
  expect(box?.height).toBe(28)
  await expect(page.locator("aside").getByText("Start a run")).toHaveCount(0)

  // The tooltip names the key.
  await plus.hover()
  const tip = page.locator("[data-slot=tooltip-content]")
  await expect(tip).toContainText("Start a run")
  await expect(tip.locator("kbd")).toHaveText("N")

  // The click opens the dialog at once, with no popover between.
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
})

test("on the page of an agent, N opens the dialog on that agent", async ({
  page,
}) => {
  await page.goto("/agents/echo")
  await expect(page.locator("[data-screen=agent]")).toBeVisible()
  await page.keyboard.press("n")
  const dialog = page.locator("[data-slot=start-dialog]")
  await expect(dialog.getByRole("radio", { name: /echo/ })).toBeChecked()
  await expect(dialog.getByLabel("Note name")).toBeFocused()
  await expect(dialog.getByLabel("Note name")).toHaveValue("")
})

test("the command menu has three groups and acts on a pick", async ({
  page,
  request,
}) => {
  // A run exists, so the "Recent runs" group has an entry.
  await startRun(request, "echo", "menu")
  await page.goto("/")
  const chord = await menuChord(page)
  const menu = page.locator("[data-slot=command-menu]")
  const dialog = page.locator("[data-slot=start-dialog]")
  const input = menu.getByRole("combobox")

  await page.keyboard.press(chord)
  await expect(menu).toBeVisible()
  await expect(input).toBeFocused()

  // The three groups, in their order.
  const groups = menu.locator("[data-group]")
  await expect(groups).toHaveCount(3)
  await expect(groups.nth(0)).toHaveAttribute("data-group", "Start a run")
  await expect(groups.nth(1)).toHaveAttribute("data-group", "Go to")
  await expect(groups.nth(2)).toHaveAttribute("data-group", "Recent runs")

  // One start entry for each agent that starts by hand, and no other.
  const start = menu.locator("[data-group='Start a run']")
  await expect(start.locator("[data-item='start:echo']")).toHaveText(
    /Start a run of echo…/
  )
  await expect(start.locator("[data-item='start:ask-agent']")).toBeVisible()
  await expect(start.locator("[data-item='start:webhook-agent']")).toHaveCount(
    0
  )
  await expect(
    start.locator("[data-item='start:fixture-placeholder']")
  ).toHaveCount(0)

  // The screens, then the agents.
  const go = menu.locator("[data-group='Go to']")
  // Each entry also holds the Enter hint, which shows on the marked one.
  await expect(go.locator("[data-item^='go:']")).toHaveText([
    /^Home/,
    /^Runs/,
    /^Schedule/,
    /^Machine/,
    /^Usage/,
  ])
  await expect(go.locator("[data-item='agent:webhook-agent']")).toHaveCount(1)

  // Up to three runs, the newest first. Other tests start runs too, so the
  // test reads the list and does not name a run.
  const recent = menu.locator("[data-group='Recent runs'] [data-item^='run:']")
  expect(await recent.count()).toBeGreaterThan(0)
  expect(await recent.count()).toBeLessThanOrEqual(3)
  await expect(recent.first()).toContainText(/#\d+/)

  // The first entry is marked, and the text filters the entries.
  await expect(menu.locator("[data-item][data-highlighted]")).toHaveCount(1)
  await input.fill("sched")
  await expect(menu.locator("[data-item]")).toHaveCount(1)
  await expect(menu.locator("[data-item='go:schedule']")).toBeVisible()
  await input.fill("no such entry")
  await expect(menu).toContainText("Nothing matches.")

  // Enter goes to the marked screen and closes the menu.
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

test("each item of the sidebar leads to a screen", async ({ page }) => {
  await page.goto("/")
  const nav = page.locator("aside nav[aria-label=Screens]")
  await expect(nav.locator("[data-nav]")).toHaveText([
    /^Home/,
    "Runs",
    "Schedule",
    "Machine",
    /^Usage/,
  ])
  for (const [id, title] of [
    ["runs", "Runs"],
    ["schedule", "Schedule"],
    ["machine", "Machine"],
    ["usage", "Usage"],
    ["home", "Home"],
  ] as const) {
    await nav.locator(`[data-nav=${id}]`).click()
    const screen = page.locator(`[data-screen=${id}]`)
    await expect(screen.getByRole("heading", { name: title })).toBeVisible()
    await expect(nav.locator(`[data-nav=${id}]`)).toHaveAttribute(
      "data-active",
      "true"
    )
  }
  // A new route opens from its own address too.
  await page.goto("/machine")
  // The title of the screen. Each card of the screen has a smaller heading.
  await expect(
    page.locator("[data-screen=machine]").getByRole("heading", { level: 3 })
  ).toHaveText("Machine")
  await expect(page.getByText(/loading|coming soon/i)).toHaveCount(0)
})

test("below 768 px the sidebar is a sheet and the run view has the full width", async ({
  page,
  request,
}) => {
  const runId = await startRun(request, "echo", "phone")
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/runs/${runId}`)
  await expect(page.locator("[data-slot=run-view]")).toBeVisible()

  // No sidebar beside the run: the run view is as wide as the window.
  await expect(page.locator("aside")).toBeHidden()
  const box = await page.locator("[data-screen=run]").boundingBox()
  expect(box?.x).toBe(0)
  expect(box?.width).toBe(390)
  expect(
    await page.locator("html").evaluate((root) => root.scrollWidth)
  ).toBeLessThanOrEqual(390)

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
  expect((await home.boundingBox())?.width).toBe(390)
  expect(
    await page.locator("html").evaluate((root) => root.scrollWidth)
  ).toBeLessThanOrEqual(390)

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

  // At 767 px it is still a sheet. At 768 px the sidebar is back and the
  // menu button is gone. An open sheet closes when the window gets wide.
  await page.setViewportSize({ width: 767, height: 844 })
  await expect(page.locator("aside")).toBeHidden()
  await menuButton.click()
  await expect(sheet).toBeVisible()
  await page.setViewportSize({ width: 768, height: 844 })
  await expect(page.locator("aside")).toBeVisible()
  await expect(sheet).toBeHidden()
  await expect(menuButton).toBeHidden()
  expect((await page.locator("aside").boundingBox())?.width).toBe(232)
})
