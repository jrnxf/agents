import { expect, test, type Locator, type Page } from "@playwright/test"

import type {
  ApiMissedSlot,
  ApiUnscheduled,
  MachineResponse,
  ApiSchedule,
  ScheduleResponse,
} from "../platform/http/api-types"
import {
  history,
  serveAllRuns,
  serveHistory,
  serveStore,
  storeEntries,
  twoAgents,
} from "./support/feed"
import {
  HOUR,
  machineBody,
  relayOn,
  scheduleOf,
  serveScheduledAgents,
  timeZone,
} from "./support/screens"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
// The browser has the zone of the schedules, so the clock times of a row
// agree with the words of its cron.
test.use({ baseURL, timezoneId: timeZone })

// Two agents of the fake service. The Runs screen shows their runs as one
// feed, built from a fixed history (e2e/support/feed.ts).
const first = "fixture-agent"
const second = "ask-agent"
const agent = "fixture-agent"

function runs(page: Page) {
  const screen = page.locator("[data-screen=runs]")
  return {
    screen,
    counts: screen.locator("[data-slot=runs-counts]"),
    card: screen.locator("[data-slot=runs-feed-card]"),
    chip: (filter: string) => screen.locator(`[data-filter=${filter}]`),
    entries: screen.locator("[data-feed-entry], [data-feed-queued]"),
  }
}

test.describe("Runs", () => {
  test("the agent and trigger menus cut the feed on the service", async ({
    page,
  }) => {
    const queries = await serveAllRuns(page, twoAgents(first, second))
    await page.goto("/runs")
    const { screen, chip, entries } = runs(page)
    await expect(chip("all")).toContainText(/38\s*runs/)

    await screen.getByRole("button", { name: /^Agent/ }).click()
    await page.getByRole("menuitemradio", { name: second }).click()
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(chip("all")).toContainText(/19\s*runs/)
    expect(queries.at(-1)?.get("agent")).toBe(second)
    await expect(screen.getByRole("button", { name: /^Agent/ })).toContainText(
      second
    )
    for (const entry of await entries.all()) {
      await expect(entry).toContainText(second)
    }

    await screen.getByRole("button", { name: /^Trigger/ }).click()
    await page.getByRole("menuitemradio", { name: "Webhook" }).click()
    await expect.poll(() => queries.at(-1)?.get("trigger")).toBe("webhook")
    await expect(chip("all")).not.toContainText(/19\s*runs/)

    // The state chips follow the cuts.
    await chip("succeeded").click()
    await expect.poll(() => queries.at(-1)?.get("filter")).toBe("succeeded")
  })

  test("older runs load by the cursor, with no run twice, also when a run changes meanwhile", async ({
    page,
    request,
  }) => {
    const queries = await serveAllRuns(page, twoAgents(first, second), 10)
    // Hold the older page until a live event has refreshed the feed. The bug:
    // the refresh cancelled the older page, and the older rows never came.
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const cursors: string[] = []
    await page.route(/\/api\/runs\?.*before=/, async (route) => {
      cursors.push(new URL(route.request().url()).searchParams.get("before")!)
      await held
      await route.fallback().catch(() => {})
    })
    await page.goto("/runs")
    const { screen, entries } = runs(page)
    await expect(entries.first()).toBeVisible()
    const more = screen.getByRole("button", { name: "Load older runs" })
    await more.click()
    await expect.poll(() => cursors.length).toBe(1)
    expect(cursors[0]).toMatch(/^\d+_[0-9a-f-]{36}$/)
    // A second stream on the page sees the live event when the app does.
    await page.evaluate(() => {
      const seen = new Set<string>()
      Object.assign(window, { seenRuns: seen })
      new EventSource("/api/events").addEventListener("run", (event) => {
        seen.add((JSON.parse(event.data) as { run: { id: string } }).run.id)
      })
    })
    const firstPages = () => queries.filter((q) => !q.has("before")).length
    const before = firstPages()
    const started = await request.post("/api/runs", {
      data: { agentId: "echo", input: "older" },
      headers: { origin: new URL(page.url()).origin },
    })
    expect(started.status()).toBe(201)
    const { run } = (await started.json()) as { run: { id: string } }
    await expect
      .poll(() =>
        page.evaluate(
          (id) =>
            (window as unknown as { seenRuns: Set<string> }).seenRuns.has(id),
          run.id
        )
      )
      .toBe(true)
    release()
    // The live change still reaches the feed: the first page loads again.
    await expect.poll(firstPages).toBeGreaterThan(before)
    await expect.poll(() => entries.count()).toBeGreaterThan(10)
    const links = await screen
      .locator("[data-feed-entry]")
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-feed-entry"))
      )
    expect(links.length).toBeGreaterThan(10)
    expect(new Set(links).size).toBe(links.length)
  })
})

/* ------------------------------------------------------------------
   Schedule
------------------------------------------------------------------ */

/**
 * Serves a schedule that the controls change, as the service does. Each
 * control sets a new state and returns the schedule. The calls are listed.
 */
async function serveSchedule(
  page: Page,
  state: {
    schedules: ApiSchedule[]
    unscheduled: ApiUnscheduled[]
    missed: ApiMissedSlot[]
  }
): Promise<string[]> {
  const calls: string[] = []
  const body = (): ScheduleResponse => ({
    now: new Date().toISOString(),
    ...state,
  })
  await page.route(/\/api\/schedule$/, (route) =>
    route.fulfill({ json: body() })
  )
  await page.route(
    /\/api\/schedule\/[^/]+\/(pause|resume|skip|run)$/,
    (route) => {
      const [, id, path] = new URL(route.request().url()).pathname.match(
        /schedule\/([^/]+)\/(\w+)$/
      ) as [string, string, string]
      // DELETE on /skip takes the skip back.
      const action =
        route.request().method() === "DELETE" && path === "skip"
          ? "unskip"
          : path
      calls.push(`${action} ${id}`)
      const index = state.schedules.findIndex((s) => s.id === id)
      const current = state.schedules[index] as ApiSchedule
      if (action === "run") {
        return route.fulfill({
          status: 201,
          json: { run: history(current.agentId).runs[2] },
        })
      }
      const paused =
        action === "pause" ? true : action === "resume" ? false : current.paused
      const next =
        (action === "skip" || action === "unskip") && current.next
          ? { ...current.next, skipped: action === "skip" }
          : current.next
      const updated: ApiSchedule = {
        ...current,
        paused,
        next,
        nextRun: paused ? null : (current.nextRun ?? current.next),
      }
      state.schedules[index] = updated
      return route.fulfill({ json: { schedule: updated } })
    }
  )
  return calls
}

function schedulePage(page: Page) {
  const screen = page.locator("[data-screen=schedule]")
  return {
    screen,
    row: (id: string) => screen.locator(`[data-schedule="${id}"]`),
  }
}

test.describe("Schedule", () => {
  test("pause, resume, skip, undo and run now call the service, and a webhook agent has no Run now", async ({
    page,
  }) => {
    const calls = await serveSchedule(page, {
      schedules: [scheduleOf("fixture-agent-s0", "fixture-agent", 2 * HOUR)],
      unscheduled: [
        { agentId: "hook-agent", triggers: ["webhook"] },
        { agentId: "echo", triggers: ["manual"] },
      ],
      missed: [],
    })
    await page.goto("/schedule")
    const { screen, row } = schedulePage(page)
    // An agent that starts by webhook only has no Run now. An agent that
    // starts by hand has one, and it opens the start dialog on that agent.
    await expect(
      screen.locator("[data-schedule-none=hook-agent]").getByRole("button")
    ).toHaveCount(0)
    await screen
      .locator("[data-schedule-none=echo]")
      .getByRole("button", { name: "Run now" })
      .click()
    await expect(page.getByRole("dialog")).toContainText("echo")
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)

    const line = row("fixture-agent-s0")

    const menu = () =>
      line.getByRole("button", { name: "More actions for fixture-agent" })

    // Skip next sits in the menu. The note and the toast each take it back.
    await menu().click()
    await page.getByRole("menuitem", { name: /Skip next/ }).click()
    await expect(line).toContainText("Will skip")
    await line.getByRole("button", { name: "Undo" }).click()
    await expect(line).not.toContainText("Will skip")
    // The undo also closes the toast, so no stale Undo stays on the screen.
    await expect(page.locator("[data-slot=toast]")).toHaveCount(0, {
      timeout: 2_000,
    })
    await menu().click()
    await page.getByRole("menuitem", { name: /Skip next/ }).click()
    await page
      .locator("[data-slot=toast]")
      .getByRole("button", { name: "Undo" })
      .click()
    await expect(line).not.toContainText("Will skip")

    await menu().click()
    await page.getByRole("menuitem", { name: "Pause" }).click()
    await expect(line).toContainText("Paused")
    await expect(menu()).toHaveCount(0)
    await line.getByRole("button", { name: "Resume" }).click()
    await expect(menu()).toBeVisible()
    await line.getByRole("button", { name: "Run now" }).click()
    await expect
      .poll(() => calls)
      .toEqual([
        "skip fixture-agent-s0",
        "unskip fixture-agent-s0",
        "skip fixture-agent-s0",
        "unskip fixture-agent-s0",
        "pause fixture-agent-s0",
        "resume fixture-agent-s0",
        "run fixture-agent-s0",
      ])
  })
})

/* ------------------------------------------------------------------
   Machine
------------------------------------------------------------------ */

async function serveMachine(page: Page, body: MachineResponse) {
  await page.route(/\/api\/machine$/, (route) => route.fulfill({ json: body }))
}

test.describe("Machine", () => {
  test("the clock of the header ticks, and the sparklines are not drawn again", async ({
    page,
  }) => {
    await serveMachine(page, machineBody())
    await page.goto("/machine")
    const screen = page.locator("[data-screen=machine]")
    await expect(screen.locator("[data-sparkline=line]").first()).toBeVisible()
    // Counts each change in the sparklines, such as a new node or a new
    // path, from this point on.
    const watched = await page.evaluate(() => {
      const writes = { count: 0 }
      Object.assign(window, { sparkWrites: writes })
      const observer = new MutationObserver((records) => {
        writes.count += records.length
      })
      const sparklines = document.querySelectorAll("[data-sparkline]")
      for (const sparkline of sparklines) {
        observer.observe(sparkline, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        })
      }
      return sparklines.length
    })
    expect(watched).toBeGreaterThan(0)
    const header = screen.getByText(/^updated \d+s ago$/)
    for (let tick = 0; tick < 2; tick++) {
      const seen = await header.innerText()
      await expect(header).not.toHaveText(seen)
    }
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { sparkWrites: { count: number } }).sparkWrites
            .count
      )
    ).toBe(0)
  })
})

/* ------------------------------------------------------------------
   Skeletons
------------------------------------------------------------------ */

/** Holds the answers of a route until the returned function runs. */
async function hold(page: Page, url: string | RegExp) {
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(url, async (route) => {
    await held
    await route.fallback()
  })
  return () => release()
}

/** The boxes of the elements that the locator finds. */
const boxesOf = (locator: Locator) =>
  locator.evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect()
      return [box.x, box.y, box.width, box.height]
    })
  )

// Each screen shows a skeleton in the shape of its content while its data
// loads (no "Loading" text), and nothing moves when the data comes.
test("each screen holds its place with a skeleton, and nothing moves when the data comes", async ({
  page,
}) => {
  const noLoadingText = async (screen: Locator) => {
    await expect(screen).toHaveAttribute("aria-busy", "true")
    await expect(screen).not.toContainText(/loading/i)
  }

  // Runs: the feed, its card and the two menus.
  await serveAllRuns(page, twoAgents(first, second))
  const releaseRuns = await hold(page, /\/api\/runs\?/)
  await page.goto("/runs")
  const { screen: runsScreen, card } = runs(page)
  const feedSkeleton = runsScreen.locator("[data-slot=runs-feed-skeleton]")
  await expect(feedSkeleton).toBeVisible()
  await noLoadingText(runsScreen)
  const feedParts =
    "[data-slot=runs-feed-skeleton], [data-slot=runs-feed], [data-slot=runs-feed-skeleton-card], [data-slot=runs-feed-card], [data-cut]"
  const tops = () =>
    runsScreen
      .locator(feedParts)
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().y))
  const feedBefore = await tops()
  expect(feedBefore).toHaveLength(4)
  releaseRuns()
  await expect(card).toBeVisible()
  await expect(feedSkeleton).toHaveCount(0)
  expect(await tops()).toEqual(feedBefore)

  // Schedule and Machine, at a wide and a narrow window.
  const schedules = [
    scheduleOf("echo-s0", "echo", HOUR),
    scheduleOf("fixture-agent-s0", "fixture-agent", 2 * HOUR),
  ]
  const unscheduled = await serveScheduledAgents(page, baseURL, schedules)
  await serveSchedule(page, { schedules, unscheduled, missed: [] })
  // The skeleton of the Relay card has the box of a quiet relay.
  await serveMachine(page, machineBody({ relay: relayOn() }))
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 })

    const releaseSchedule = await hold(page, /\/api\/schedule$/)
    await page.goto("/schedule")
    const { screen: schedule } = schedulePage(page)
    await noLoadingText(schedule)
    await expect(schedule.locator("[data-slot=schedule-row]")).toHaveCount(
      schedules.length + unscheduled.length + 1
    )
    const scheduleBoxes = () =>
      boxesOf(
        schedule.locator("[data-slot=schedule-row], [data-section=missed]")
      )
    const scheduleBefore = await scheduleBoxes()
    releaseSchedule()
    await expect(schedule).not.toHaveAttribute("aria-busy", "true")
    await expect(schedule.locator("[data-schedule]")).toHaveCount(2)
    expect(await scheduleBoxes()).toEqual(scheduleBefore)

    const releaseMachine = await hold(page, /\/api\/machine$/)
    await page.goto("/machine")
    const machine = page.locator("[data-screen=machine]")
    await noLoadingText(machine)
    const cards = machine.locator("[data-slot=machine-card]")
    await expect(cards).toHaveCount(8)
    const machineBefore = await boxesOf(cards)
    releaseMachine()
    await expect(machine.locator("[data-card=cpu]")).toBeVisible()
    await expect(machine).not.toHaveAttribute("aria-busy", "true")
    expect(await boxesOf(cards)).toEqual(machineBefore)
  }
  await page.setViewportSize({ width: 1280, height: 720 })

  // The Runs tab of an agent. The tabs are the real ones, so they do not move.
  const agentScreen = page.locator("[data-screen=agent]")
  await serveHistory(page, agent, history(agent))
  const releaseAgentRuns = await hold(page, `**/api/agents/${agent}/runs?*`)
  await page.goto(`/agents/${agent}`)
  const agentSkeleton = agentScreen.locator("[data-slot=runs-feed-skeleton]")
  await expect(agentSkeleton).toBeVisible()
  await noLoadingText(agentScreen)
  await expect(agentScreen.getByRole("tab")).toHaveText([
    "Runs",
    "Settings",
    "Store",
    "Source",
  ])
  const tabsBox = () => boxesOf(agentScreen.locator("[data-slot=tabs-list]"))
  const tabsBefore = await tabsBox()
  const cardBefore = await boxesOf(
    agentScreen.locator("[data-slot=runs-feed-skeleton] > :last-child")
  )
  releaseAgentRuns()
  await expect(agentScreen.locator("[data-feed-fold]")).toHaveCount(2)
  await expect(agentSkeleton).toHaveCount(0)
  expect(await tabsBox()).toEqual(tabsBefore)
  // The card has the place and the width of its skeleton. Its height is the
  // height of the runs.
  expect(
    (await boxesOf(agentScreen.locator("[data-slot=runs-feed-card]"))).map(
      (box) => box.slice(0, 3)
    )
  ).toEqual(cardBefore.map((box) => box.slice(0, 3)))

  // The Store tab: a row of the skeleton and a real row share a place.
  await serveStore(page, agent, storeEntries())
  const releaseStore = await hold(page, `**/api/agents/${agent}/store`)
  await page.goto(`/agents/${agent}?tab=store`)
  await expect(agentScreen.locator("[data-slot=store-skeleton]")).toBeVisible()
  const storeRow = agentScreen.locator("[data-panel=store] li").first()
  const storeBefore = await boxesOf(storeRow)
  releaseStore()
  await expect(agentScreen.locator("[data-key]")).toHaveCount(4)
  expect(await boxesOf(storeRow)).toEqual(storeBefore)

  // The Source tab: the header of the code block keeps its place.
  const releaseSource = await hold(page, "**/api/agents/ask-agent/source")
  await page.goto("/agents/ask-agent?tab=source")
  const sourceSkeleton = agentScreen.locator(
    "[data-slot=agent-source-skeleton]"
  )
  await expect(sourceSkeleton).toBeVisible()
  const header = (root: Locator) =>
    boxesOf(root.locator("[data-slot=code-block-header]"))
  const headerBefore = await header(sourceSkeleton)
  releaseSource()
  const source = agentScreen.locator("[data-slot=agent-source]")
  await expect(source).toContainText('id: "ask-agent"')
  expect(await header(source)).toEqual(headerBefore)

  // Each other tab has a skeleton in its own shape while the agent loads.
  const releaseAgent = await hold(page, "**/api/agents/echo")
  for (const [tab, slot] of [
    ["settings", "settings-skeleton"],
    ["store", "store-skeleton"],
    ["source", "agent-source-skeleton"],
  ]) {
    await page.goto(`/agents/echo?tab=${tab}`)
    await expect(agentScreen.locator(`[data-slot=${slot}]`)).toBeVisible()
    await expect(agentScreen).not.toContainText(/loading/i)
  }
  await page.goto("/agents/echo?tab=settings")
  await expect(
    agentScreen.locator("[data-slot=settings-skeleton] [data-panel]")
  ).toHaveCount(4)
  releaseAgent()
  await expect(agentScreen.locator("[data-slot=agent-settings]")).toBeVisible()
  await expect(
    agentScreen.locator("[data-slot=settings-skeleton]")
  ).toHaveCount(0)
})
