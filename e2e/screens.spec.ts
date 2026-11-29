import { expect, test, type Page } from "@playwright/test"

import type {
  ApiMissedSlot,
  ApiUnscheduled,
  MachineResponse,
  ApiSchedule,
  ScheduleResponse,
} from "../platform/http/api-types"
import { history, serveAllRuns, twoAgents } from "./support/feed"
import {
  GIB,
  HOUR,
  MINUTE,
  machineBody,
  notRun,
  ranLate,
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
  test("the feed of all agents has an agent column", async ({ page }) => {
    await serveAllRuns(page, twoAgents(first, second))
    await page.goto("/runs")
    const { screen, card, chip } = runs(page)
    await expect(screen.getByRole("heading", { name: "Runs" })).toBeVisible()
    await expect(chip("all")).toContainText(/38\s*runs/)
    await expect(chip("all")).toHaveAttribute("aria-pressed", "true")
    // The agent of each run stands in its own column, with the trigger on
    // the second line.
    const run = card.locator("[data-feed-entry]", {
      hasText: "Saved the note weekly-plan",
    })
    await expect(run.first()).toContainText(/fixture-agent|ask-agent/)
    await expect(
      card.getByText(/Started (by hand|by webhook|on schedule)/).first()
    ).toBeVisible()
    // Runs of two agents never fold together.
    for (const fold of await card.locator("[data-feed-fold]").all()) {
      const text = (await fold.innerText()).replace(/\s+/g, " ")
      expect(text.includes(first) && text.includes(second)).toBe(false)
    }
  })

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

  test("the menus stand after the counts, and the summary under them", async ({
    page,
  }) => {
    await serveAllRuns(page, twoAgents(first, second))
    await page.goto("/runs")
    const { counts, card, chip } = runs(page)
    await expect(chip("all")).toContainText(/38\s*runs/)
    const box = async (selector: string) => {
      const found = await counts.locator(selector).boundingBox()
      if (!found) throw new Error(`No box for ${selector}`)
      return found
    }
    // The two menus are one group on the line of the counts, 20 px after
    // the last count.
    const last = await box("[data-filter=missed]")
    const agent = await box("[data-cut=agent]")
    const trigger = await box("[data-cut=trigger]")
    expect(agent.y).toBe(last.y)
    expect(trigger.y).toBe(last.y)
    expect(agent.x - (last.x + last.width)).toBe(20)
    expect(trigger.x - (agent.x + agent.width)).toBe(6)
    // The summary has its own line, and it ends at the right of the card.
    const summary = await box("[data-slot=runs-summary]")
    const feed = await card.boundingBox()
    if (!feed) throw new Error("No box for the card")
    await expect(counts.locator("[data-slot=runs-summary]")).toContainText(
      /median .* in total/
    )
    expect(summary.y).toBeGreaterThanOrEqual(last.y + last.height)
    expect(summary.x + summary.width).toBeCloseTo(feed.x + feed.width, 0)
    // The agent of a run is its own column, at the left of the result.
    const run = card.locator("[data-feed-entry]").first()
    const name = await run
      .getByText(first, { exact: true })
      .first()
      .boundingBox()
    const text = await run
      .getByText(/round 18/)
      .first()
      .boundingBox()
    if (!name || !text) throw new Error("The run has no agent column.")
    expect(name.x).toBeLessThan(text.x)
    expect(text.x - name.x).toBe(116)
  })

  test("a feed with no run says why", async ({ page }) => {
    await serveAllRuns(page, { runs: [], missed: [] })
    await page.goto("/runs")
    const { screen, card, chip } = runs(page)
    await expect(chip("all")).toContainText(/0\s*runs/)
    await expect(card).toHaveText("No run yet.")
    // A menu stays in the page while it animates out. The next menu opens
    // only after it goes, so a name such as "All" finds one item.
    const menus = page.getByRole("menu")
    await screen.getByRole("button", { name: /^Agent/ }).click()
    await page.getByRole("menuitemradio", { name: second }).click()
    await expect(menus).toHaveCount(0)
    await expect(card).toHaveText("This agent has no run yet.")
    await screen.getByRole("button", { name: /^Trigger/ }).click()
    await page.getByRole("menuitemradio", { name: "Webhook" }).click()
    await expect(menus).toHaveCount(0)
    await expect(card).toHaveText("This agent has no run with this trigger.")
    await screen.getByRole("button", { name: /^Agent/ }).click()
    await page.getByRole("menuitemradio", { name: "All" }).click()
    await expect(card).toHaveText("No run has this trigger.")
  })

  test("older runs load by the cursor, with no run twice", async ({ page }) => {
    const queries = await serveAllRuns(page, twoAgents(first, second), 10)
    await page.goto("/runs")
    const { screen, entries } = runs(page)
    await expect(entries.first()).toBeVisible()
    const more = screen.getByRole("button", { name: "Load older runs" })
    await more.click()
    await expect.poll(() => queries.length).toBeGreaterThan(1)
    expect(queries.at(-1)?.get("before")).toMatch(/^\d+_[0-9a-f-]{36}$/)
    await expect.poll(() => entries.count()).toBeGreaterThan(10)
    const links = await screen
      .locator("[data-feed-entry]")
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-feed-entry"))
      )
    expect(links.length).toBeGreaterThan(10)
    expect(new Set(links).size).toBe(links.length)
  })

  test("the skeleton has the rows of the feed, and nothing moves", async ({
    page,
  }) => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await serveAllRuns(page, twoAgents(first, second))
    await page.route(/\/api\/runs\?/, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto("/runs")
    const { screen, card } = runs(page)
    const skeleton = screen.locator("[data-slot=runs-feed-skeleton]")
    await expect(skeleton).toBeVisible()
    await expect(screen).toHaveAttribute("aria-busy", "true")
    await expect(screen).not.toContainText(/loading/i)
    await expect(screen.getByRole("heading", { name: "Runs" })).toBeVisible()
    // The menus are in the skeleton already, and the card keeps its place.
    for (const name of ["agent", "trigger"]) {
      await expect(skeleton.locator(`[data-cut=${name}]`)).toBeDisabled()
    }
    // The feed, its card and the two menus. The menus move to the right when
    // the counts come, and they stay on their line.
    const tops = () =>
      screen
        .locator(
          "[data-slot=runs-feed-skeleton], [data-slot=runs-feed], [data-slot=runs-feed-skeleton-card], [data-slot=runs-feed-card], [data-cut]"
        )
        .evaluateAll((nodes) =>
          nodes.map((node) => node.getBoundingClientRect().y)
        )
    const before = await tops()
    expect(before).toHaveLength(4)
    release()
    await expect(card).toBeVisible()
    await expect(skeleton).toHaveCount(0)
    expect(await tops()).toEqual(before)
  })

  test("a phone screen has no horizontal scroll, in light and dark", async ({
    page,
  }) => {
    await serveAllRuns(page, twoAgents(first, second))
    await page.setViewportSize({ width: 390, height: 844 })
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto("/runs")
      await expect(runs(page).chip("all")).toContainText(/38\s*runs/)
      const overflow = await page
        .locator("html")
        .evaluate((root) => root.scrollWidth - root.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)
      // The two menus stay on one line, under the counts.
      const [agent, trigger, last] = await Promise.all(
        ["[data-cut=agent]", "[data-cut=trigger]", "[data-filter=missed]"].map(
          (selector) => page.locator(selector).boundingBox()
        )
      )
      expect(agent?.y).toBe(trigger?.y)
      expect(agent?.y).toBeGreaterThan(last?.y ?? Infinity)
      // The button of the sidebar is an icon, so it has a tooltip.
      const menu = page.getByRole("button", { name: "Open the menu" })
      await menu.hover()
      await expect(page.locator("[data-slot=tooltip-content]")).toHaveText(
        "Open the menu"
      )
      await page.mouse.move(200, 400)
      await expect(page.locator("[data-slot=tooltip-content]")).toHaveCount(0)
    }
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
      const [, id, action] = new URL(route.request().url()).pathname.match(
        /schedule\/([^/]+)\/(\w+)$/
      ) as [string, string, string]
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
        action === "skip" && current.next
          ? { ...current.next, skipped: true }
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
  test("Up next lists the coming runs with the wait, the cron and the controls", async ({
    page,
  }) => {
    const later = scheduleOf("echo-s0", "echo", 9 * HOUR + 10 * MINUTE)
    const soon = scheduleOf(
      "fixture-agent-s0",
      "fixture-agent",
      2 * HOUR + 33 * MINUTE
    )
    await serveSchedule(page, {
      schedules: [later, soon],
      unscheduled: [{ agentId: "ask-agent", triggers: ["manual"] }],
      missed: [ranLate(later)],
    })
    await page.goto("/schedule")
    const { screen, row } = schedulePage(page)
    await expect(
      screen.getByRole("heading", { name: "Schedule" })
    ).toBeVisible()
    await expect(screen.getByText("Up next")).toBeVisible()
    // The soonest run is first.
    await expect(screen.locator("[data-schedule]")).toHaveCount(2)
    await expect(screen.locator("[data-schedule]").first()).toHaveAttribute(
      "data-schedule",
      "fixture-agent-s0"
    )
    const first = row("fixture-agent-s0")
    await expect(first).toContainText("in 2h 33m")
    await expect(first).toContainText("fixture-agent")
    // The time of the next run is the time in the words of the cron. A slot
    // of the next day has its weekday before the time.
    const clock = soon.nextRun?.at.slice(11, 16) ?? ""
    await expect(first).toContainText(
      new RegExp(`in 2h 33m\\s*(\\w{3} )?${clock}`)
    )
    expect(soon.words).toBe(`At ${clock} (Etc/UTC)`)
    await expect(first).toContainText(soon.words)
    await expect(first).toContainText(soon.cron)
    for (const name of ["Pause", "Skip next", "Run now"]) {
      await expect(first.getByRole("button", { name })).toBeVisible()
    }
    // An agent with no schedule has only the run button.
    const none = screen.locator("[data-schedule-none=ask-agent]")
    await expect(none).toContainText("No schedule")
    await expect(none.getByRole("button")).toHaveText(["Run now"])
  })

  test("pause, resume, skip and run now call the service", async ({ page }) => {
    const calls = await serveSchedule(page, {
      schedules: [scheduleOf("fixture-agent-s0", "fixture-agent", 2 * HOUR)],
      unscheduled: [],
      missed: [],
    })
    await page.goto("/schedule")
    const { row } = schedulePage(page)
    const line = row("fixture-agent-s0")

    await line.getByRole("button", { name: "Skip next" }).click()
    await expect(line).toContainText("Skipped the slot of")
    await line.getByRole("button", { name: "Pause" }).click()
    await expect(line).toContainText("Paused")
    await expect(line.getByRole("button", { name: "Skip next" })).toBeDisabled()
    await line.getByRole("button", { name: "Resume" }).click()
    await expect(line.getByRole("button", { name: "Pause" })).toBeVisible()
    await line.getByRole("button", { name: "Run now" }).click()
    await expect
      .poll(() => calls)
      .toEqual([
        "skip fixture-agent-s0",
        "pause fixture-agent-s0",
        "resume fixture-agent-s0",
        "run fixture-agent-s0",
      ])
  })

  test("Run now for an agent with no schedule opens the start dialog", async ({
    page,
  }) => {
    await serveSchedule(page, {
      schedules: [],
      unscheduled: [{ agentId: "echo", triggers: ["manual"] }],
      missed: [],
    })
    await page.goto("/schedule")
    const { screen } = schedulePage(page)
    await screen.getByRole("button", { name: "Run now" }).click()
    await expect(page.getByRole("dialog")).toContainText("echo")
  })

  test("an agent that starts by webhook only has no Run now", async ({
    page,
  }) => {
    await serveSchedule(page, {
      schedules: [],
      unscheduled: [
        { agentId: "hook-agent", triggers: ["webhook"] },
        { agentId: "echo", triggers: ["manual"] },
      ],
      missed: [],
    })
    await page.goto("/schedule")
    const { screen } = schedulePage(page)
    const hook = screen.locator("[data-schedule-none=hook-agent]")
    await expect(hook).toContainText("It starts by webhook only.")
    await expect(hook.getByRole("button")).toHaveCount(0)
    const echo = screen.locator("[data-schedule-none=echo]")
    await expect(echo).toContainText("It starts by hand only.")
    await echo.getByRole("button", { name: "Run now" }).click()
    await expect(page.getByRole("dialog")).toContainText("echo")
  })

  test("Missed slots show what ran late and what did not run", async ({
    page,
  }) => {
    const first = scheduleOf("echo-s0", "echo", HOUR)
    const second = scheduleOf("fixture-agent-s0", "fixture-agent", 2 * HOUR)
    await serveSchedule(page, {
      schedules: [first, second],
      unscheduled: [],
      missed: [ranLate(first), notRun(second)],
    })
    await page.goto("/schedule")
    const { screen } = schedulePage(page)
    await expect(screen.getByText("Missed slots, last 7 days")).toBeVisible()
    const late = screen.locator("[data-missed=ran_late]")
    await expect(late).toContainText("echo")
    // The row says once that the run came at the restart, and how late.
    await expect(late).toContainText("Ran at restart")
    expect((await late.innerText()).match(/ran at restart/gi)).toHaveLength(1)
    await expect(late).toContainText("The run started 26 min late.")
    await expect(late.getByRole("link", { name: /Run #27/ })).toHaveAttribute(
      "href",
      /\/runs\/00000000-0000-4000-8000-000000000027$/
    )
    const lost = screen.locator("[data-missed=not_run]")
    await expect(lost).toContainText("fixture-agent")
    await expect(lost).toContainText("No run")
    await expect(lost).toContainText("The service was down from")
    await expect(lost.getByRole("link")).toHaveCount(0)
  })

  test("a list with no row says so", async ({ page }) => {
    await serveSchedule(page, { schedules: [], unscheduled: [], missed: [] })
    await page.goto("/schedule")
    const { screen } = schedulePage(page)
    await expect(screen.locator("[data-section=up-next]")).toHaveText(
      "No agent has a schedule."
    )
    await expect(screen.locator("[data-section=missed]")).toHaveText(
      "No slot was missed."
    )
  })

  test("the skeleton holds the rows, and nothing moves", async ({ page }) => {
    // The skeleton takes its rows from the triggers of the agents.
    const schedules = [
      scheduleOf("echo-s0", "echo", HOUR),
      scheduleOf("fixture-agent-s0", "fixture-agent", 2 * HOUR),
    ]
    const unscheduled = await serveScheduledAgents(page, baseURL, schedules)
    expect(unscheduled.length).toBeGreaterThan(0)
    await serveSchedule(page, { schedules, unscheduled, missed: [] })
    let held = Promise.resolve()
    await page.route(/\/api\/schedule$/, async (route) => {
      await held
      await route.fallback()
    })
    for (const width of [1280, 390]) {
      let release: () => void = () => {}
      held = new Promise<void>((resolve) => (release = resolve))
      await page.setViewportSize({ width, height: 844 })
      await page.goto("/schedule")
      const { screen } = schedulePage(page)
      await expect(screen).toHaveAttribute("aria-busy", "true")
      await expect(screen).not.toContainText(/loading/i)
      await expect(
        screen.getByRole("heading", { name: "Schedule" })
      ).toBeVisible()
      // Each row of the skeleton has the place and the size of its row.
      const rows = screen.locator("[data-slot=schedule-row]")
      await expect(rows).toHaveCount(schedules.length + unscheduled.length + 1)
      const boxes = () =>
        screen
          .locator("[data-slot=schedule-row], [data-section=missed]")
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const box = node.getBoundingClientRect()
              return [box.x, box.y, box.width, box.height]
            })
          )
      const before = await boxes()
      release()
      await expect(screen).not.toHaveAttribute("aria-busy", "true")
      await expect(screen.locator("[data-schedule]")).toHaveCount(2)
      expect(await boxes()).toEqual(before)
    }
  })

  test("a phone screen has no horizontal scroll, in light and dark", async ({
    page,
  }) => {
    const schedule = scheduleOf("echo-s0", "echo", HOUR)
    await serveSchedule(page, {
      schedules: [schedule],
      unscheduled: [{ agentId: "ask-agent", triggers: ["manual"] }],
      missed: [ranLate(schedule)],
    })
    await page.setViewportSize({ width: 390, height: 844 })
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto("/schedule")
      await expect(page.locator("[data-schedule]")).toHaveCount(1)
      const overflow = await page
        .locator("html")
        .evaluate((root) => root.scrollWidth - root.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)
      // The buttons are still there, by their names. A narrow list shows
      // only their icons, so each one has a tooltip.
      const pause = page
        .locator("[data-schedule]")
        .getByRole("button", { name: "Pause" })
      await expect(pause).toBeVisible()
      await expect(pause).toHaveText("", { useInnerText: true })
      await pause.hover()
      await expect(page.getByText("Pause this schedule")).toBeVisible()
      await page
        .locator("[data-schedule]")
        .getByRole("button", { name: "Skip next" })
        .hover()
      await expect(page.getByText(/^Skip the run of \d\d:\d\d$/)).toBeVisible()
      await page.mouse.move(0, 0)
    }
  })
})

/* ------------------------------------------------------------------
   Machine
------------------------------------------------------------------ */

async function serveMachine(page: Page, body: MachineResponse) {
  await page.route(/\/api\/machine$/, (route) => route.fulfill({ json: body }))
}

test.describe("Machine", () => {
  test("hero cards for CPU, memory and live runs, each with a sparkline", async ({
    page,
  }) => {
    await serveMachine(page, machineBody())
    await page.goto("/machine")
    const screen = page.locator("[data-screen=machine]")
    await expect(screen.getByRole("heading", { name: "Machine" })).toBeVisible()
    await expect(screen).toContainText(/updated \d+ s ago/)

    const cpu = screen.locator("[data-card=cpu]")
    await expect(cpu).toContainText("12 CPUs")
    await expect(cpu).toContainText("1.42")
    await expect(cpu).toContainText("load, 1 min")
    const memory = screen.locator("[data-card=memory]")
    await expect(memory).toContainText("16 GiB in all")
    await expect(memory).toContainText("5.1 GiB")
    await expect(memory).toContainText("free")
    const live = screen.locator("[data-card=runs]")
    await expect(live).toContainText("limit 4")
    await expect(live).toContainText("2 of 4")
    await expect(live).toContainText("run now")

    // A measured value is a line over its area.
    for (const card of [cpu, memory]) {
      const paths = card.locator("[data-sparkline=line] path")
      await expect(paths).toHaveCount(2)
      await expect(paths.first()).toHaveAttribute("d", /^M[\d.]+ 40\.0L.*Z$/)
      await expect(paths.last()).toHaveAttribute("d", /^M[\d.]+ [\d.]+L/)
    }
  })

  test("the clock of the header ticks, and the sparklines do not draw again", async ({
    page,
  }) => {
    // A hook that React reads at its start. It counts each sparkline that
    // gets new props in a commit. The build is minified, so the sparkline
    // is known by its `line` prop and not by its name.
    await page.addInitScript(() => {
      const seen = new WeakSet<object>()
      let draws = 0
      type Fiber = {
        child: Fiber | null
        sibling: Fiber | null
        memoizedProps: { line?: string } | null
      }
      Object.assign(window, { sparkDraws: () => draws })
      Object.defineProperty(window, "__REACT_DEVTOOLS_GLOBAL_HOOK__", {
        value: {
          supportsFiber: true,
          renderers: new Map(),
          inject: () => 1,
          checkDCE: () => {},
          onCommitFiberUnmount: () => {},
          onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
            const walk = (fiber: Fiber | null) => {
              for (let f = fiber; f; f = f.sibling) {
                const props = f.memoizedProps
                if (
                  props &&
                  typeof props.line === "string" &&
                  !seen.has(props)
                ) {
                  seen.add(props)
                  draws += 1
                }
                walk(f.child)
              }
            }
            walk(root.current)
          },
        },
      })
    })
    await serveMachine(page, machineBody())
    await page.goto("/machine")
    const screen = page.locator("[data-screen=machine]")
    await expect(screen.locator("[data-sparkline=line]").first()).toBeVisible()
    const header = screen.getByText(/^updated \d+ s ago$/)
    const first = await header.innerText()
    await expect(header).not.toHaveText(first)
    const draws = () =>
      page.evaluate(() =>
        (window as unknown as { sparkDraws: () => number }).sparkDraws()
      )
    const before = await draws()
    expect(before).toBeGreaterThan(0)
    const second = await header.innerText()
    await expect(header).not.toHaveText(second)
    await expect(header).not.toHaveText(await header.innerText())
    expect(await draws()).toBe(before)
  })

  test("the live runs and the queue are bars, with a hole at a stop", async ({
    page,
  }) => {
    await serveMachine(page, machineBody())
    await page.goto("/machine")
    const screen = page.locator("[data-screen=machine]")
    // One bar for 30 minutes in the hero card, one for an hour in the small
    // card. The stop of 80 minutes leaves parts with no sample and no bar.
    for (const [card, parts] of [
      ["runs", 48],
      ["queue", 24],
    ] as const) {
      const chart = screen.locator(`[data-card=${card}] [data-sparkline=bars]`)
      const bars = await chart.locator("line").count()
      // The stop is longer than two parts of the hero card, so one is empty.
      expect(bars).toBeLessThan(card === "runs" ? parts : parts + 1)
      expect(bars).toBeGreaterThan(parts * 0.9)
      // Most of the day no run is live: those parts have a low mark.
      expect(await chart.locator("[data-bar=none]").count()).toBeGreaterThan(
        await chart.locator("[data-bar=run]").count()
      )
    }
    // The highest bar of the live runs is the limit: 4 runs of 4.
    const tops = await screen
      .locator("[data-card=runs] [data-bar=run]")
      .evaluateAll((lines) => lines.map((line) => line.getAttribute("y2")))
    expect(Math.min(...tops.map(Number))).toBe(4)
    // The uptime line drops at the stop and comes back.
    await expect(
      screen.locator("[data-card=uptime] [data-sparkline] path")
    ).toHaveAttribute("d", /^M[\d.]+ 8L[\d.]+ 8(L[\d.]+ 32){2}(L[\d.]+ 8){2}$/)
  })

  test("small cards for the disk, Postgres, the queue and the uptime", async ({
    page,
  }) => {
    await serveMachine(
      page,
      machineBody({ disk: { totalBytes: 512 * GIB, freeBytes: 46 * GIB } })
    )
    await page.goto("/machine")
    const screen = page.locator("[data-screen=machine]")
    const disk = screen.locator("[data-card=disk]")
    await expect(disk).toContainText("46 GiB")
    await expect(disk).toContainText("free, 9%")
    await expect(disk).toContainText("Low")
    const db = screen.locator("[data-card=postgres]")
    await expect(db).toContainText("version 17.2")
    await expect(db).toContainText("184 MiB")
    const queue = screen.locator("[data-card=queue]")
    await expect(queue).toContainText("oldest 12 s")
    await expect(queue).toContainText("3")
    await expect(queue).toContainText("jobs wait")
    const up = screen.locator("[data-card=uptime]")
    await expect(up).toContainText("4h 17m")
    await expect(up).toContainText("Restarted")
    await expect(up).toContainText("v0.9.3")
    // A trend is a line with no area.
    for (const card of [disk, db, up]) {
      const paths = card.locator("[data-sparkline=line] path")
      await expect(paths).toHaveCount(1)
      await expect(paths).toHaveAttribute("d", /^M/)
    }
    await expect(queue.locator("[data-sparkline=bars] line")).not.toHaveCount(0)
  })

  test("a healthy disk has no badge, and a stopped Postgres says so", async ({
    page,
  }) => {
    await serveMachine(
      page,
      machineBody({
        disk: { totalBytes: 512 * GIB, freeBytes: 300 * GIB },
        postgres: {
          up: false,
          version: null,
          sizeBytes: null,
          connections: null,
          maxConnections: null,
        },
        queue: { queued: 0, oldestWaitSeconds: null },
        uptime: {
          startedAt: new Date(Date.now() - 5 * 86400_000).toISOString(),
          seconds: 5 * 86400,
        },
        version: null,
      })
    )
    await page.goto("/machine")
    const screen = page.locator("[data-screen=machine]")
    await expect(screen.locator("[data-card=disk]")).not.toContainText("Low")
    // The card says once that Postgres is down.
    const postgres = screen.locator("[data-card=postgres]")
    await expect(postgres).toContainText("Down")
    expect((await postgres.innerText()).match(/down/gi)).toHaveLength(1)
    await expect(postgres).toContainText("No data")
    await expect(screen.locator("[data-card=queue]")).toContainText("0")
    await expect(screen.locator("[data-card=queue]")).toContainText("jobs wait")
    await expect(screen.locator("[data-card=uptime]")).not.toContainText(
      "Restarted"
    )
    await expect(screen.locator("[data-card=uptime]")).toContainText("5d 0h")
  })

  test("the real service answers with its own host", async ({ page }) => {
    await page.goto("/machine")
    const screen = page.locator("[data-screen=machine]")
    await expect(screen.locator("[data-card=cpu]")).toContainText(/\d+ CPUs?/)
    await expect(screen.locator("[data-card=uptime]")).toContainText(
      /\d+[dhms]/
    )
    await expect(screen).not.toContainText(/NaN|undefined/)
  })

  test("the skeleton holds the cards, and nothing moves", async ({ page }) => {
    await serveMachine(page, machineBody())
    let held = Promise.resolve()
    await page.route(/\/api\/machine$/, async (route) => {
      await held
      await route.fallback()
    })
    for (const width of [1280, 390]) {
      let release: () => void = () => {}
      held = new Promise<void>((resolve) => (release = resolve))
      await page.setViewportSize({ width, height: 844 })
      await page.goto("/machine")
      const screen = page.locator("[data-screen=machine]")
      await expect(screen).toHaveAttribute("aria-busy", "true")
      await expect(screen).not.toContainText(/loading/i)
      await expect(
        screen.getByRole("heading", { name: "Machine", exact: true })
      ).toBeVisible()
      // Each card of the skeleton has the place and the size of its card.
      const cards = screen.locator("[data-slot=machine-card]")
      await expect(cards).toHaveCount(7)
      const boxes = () =>
        cards.evaluateAll((nodes) =>
          nodes.map((node) => {
            const box = node.getBoundingClientRect()
            return [box.x, box.y, box.width, box.height]
          })
        )
      const before = await boxes()
      release()
      await expect(screen.locator("[data-card=cpu]")).toBeVisible()
      await expect(screen).not.toHaveAttribute("aria-busy", "true")
      expect(await boxes()).toEqual(before)
    }
  })

  test("a phone screen has no horizontal scroll, in light and dark", async ({
    page,
  }) => {
    await serveMachine(page, machineBody())
    await page.setViewportSize({ width: 390, height: 844 })
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await page.goto("/machine")
      await expect(page.locator("[data-card=cpu]")).toBeVisible()
      const overflow = await page
        .locator("html")
        .evaluate((root) => root.scrollWidth - root.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)
      // A narrow card has its chart under the value, inside the card.
      for (const card of await page
        .locator("[data-card=disk], [data-card=uptime]")
        .all()) {
        const [box, chart, value] = await Promise.all([
          card.boundingBox(),
          card.locator("[data-sparkline]").boundingBox(),
          card.locator("[data-sparkline]").evaluate((svg) => {
            const text = svg.parentElement?.previousElementSibling
            return text?.getBoundingClientRect().bottom ?? 0
          }),
        ])
        if (!box || !chart) throw new Error("The card has no chart.")
        expect(chart.y).toBeGreaterThanOrEqual(value)
        expect(chart.x).toBeGreaterThanOrEqual(box.x)
        expect(chart.x + chart.width).toBeLessThanOrEqual(box.x + box.width)
      }
    }
  })
})
