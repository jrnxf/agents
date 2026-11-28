import { expect, test, type Page } from "@playwright/test"

import type {
  ApiMachineSample,
  ApiMissedSlot,
  MachineResponse,
  ApiSchedule,
  ScheduleResponse,
} from "../platform/http/api-types"
import { history, serveAllRuns, twoAgents } from "./support/feed"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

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
    const top = () =>
      screen
        .locator("[data-slot=runs-feed-skeleton], [data-slot=runs-feed]")
        .first()
        .evaluate((el) => el.getBoundingClientRect().y)
    const before = await top()
    release()
    await expect(card).toBeVisible()
    await expect(skeleton).toHaveCount(0)
    expect(await top()).toBe(before)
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
    }
  })
})

/* ------------------------------------------------------------------
   Schedule
------------------------------------------------------------------ */

const MINUTE = 60_000
const HOUR = 60 * MINUTE

// The slots count from the start of the test, so the waits are fixed words.
function scheduleOf(
  id: string,
  agentId: string,
  waitMs: number,
  over: Partial<ApiSchedule> = {}
): ApiSchedule {
  const at = new Date(Date.now() + waitMs + 30_000).toISOString()
  return {
    id,
    agentId,
    cron: "15 14 * * *",
    timeZone: "Etc/UTC",
    words: "Every day at 14:15 UTC",
    catchUp: "1h",
    catchUpMs: HOUR,
    paused: false,
    next: { at, key: `${at.slice(0, 16)}[Etc/UTC]`, skipped: false },
    nextRun: { at, key: `${at.slice(0, 16)}[Etc/UTC]` },
    ...over,
  }
}

/**
 * Serves a schedule that the controls change, as the service does. Each
 * control sets a new state and returns the schedule. The calls are listed.
 */
async function serveSchedule(
  page: Page,
  state: {
    schedules: ApiSchedule[]
    unscheduled: string[]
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

const lateSlot: ApiMissedSlot = {
  kind: "ran_late",
  agentId: "echo",
  slot: "2026-11-27T07:00[Etc/UTC]",
  slotAt: "2026-11-27T07:00:00.000Z",
  runId: "00000000-0000-4000-8000-000000000027",
  runNumber: 27,
  startedAt: "2026-11-27T07:26:00.000Z",
}

test.describe("Schedule", () => {
  test("Up next lists the coming runs with the wait, the cron and the controls", async ({
    page,
  }) => {
    await serveSchedule(page, {
      schedules: [
        scheduleOf("echo-s0", "echo", 9 * HOUR + 10 * MINUTE),
        scheduleOf("fixture-agent-s0", "fixture-agent", 2 * HOUR + 33 * MINUTE),
      ],
      unscheduled: ["ask-agent"],
      missed: [lateSlot],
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
    await expect(first).toContainText("Every day at 14:15 UTC")
    await expect(first).toContainText("15 14 * * *")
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
      unscheduled: ["echo"],
      missed: [],
    })
    await page.goto("/schedule")
    const { screen } = schedulePage(page)
    await screen.getByRole("button", { name: "Run now" }).click()
    await expect(page.getByRole("dialog")).toContainText("echo")
  })

  test("Missed slots show what ran late and what did not run", async ({
    page,
  }) => {
    await serveSchedule(page, {
      schedules: [],
      unscheduled: [],
      missed: [
        lateSlot,
        {
          kind: "not_run",
          agentId: "fixture-agent",
          slotCount: 1,
          firstSlot: "2026-11-26T07:00[Etc/UTC]",
          lastSlot: "2026-11-26T07:00[Etc/UTC]",
          downFrom: "2026-11-26T06:05:00.000Z",
          downTo: "2026-11-26T07:25:00.000Z",
        },
      ],
    })
    await page.goto("/schedule")
    const { screen } = schedulePage(page)
    await expect(screen.getByText("Missed slots, last 7 days")).toBeVisible()
    const late = screen.locator("[data-missed=ran_late]")
    await expect(late).toContainText("echo")
    await expect(late).toContainText("Ran at restart")
    await expect(late.getByRole("link", { name: /Run #27/ })).toHaveAttribute(
      "href",
      /\/runs\/00000000-0000-4000-8000-000000000027$/
    )
    const lost = screen.locator("[data-missed=not_run]")
    await expect(lost).toContainText("fixture-agent")
    await expect(lost).toContainText("The service was down from")
  })

  test("the skeleton holds the rows, and nothing moves", async ({ page }) => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await serveSchedule(page, {
      schedules: [scheduleOf("echo-s0", "echo", HOUR)],
      unscheduled: [],
      missed: [],
    })
    await page.route(/\/api\/schedule$/, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto("/schedule")
    const { screen } = schedulePage(page)
    await expect(screen).toHaveAttribute("aria-busy", "true")
    await expect(screen).not.toContainText(/loading/i)
    await expect(
      screen.getByRole("heading", { name: "Schedule" })
    ).toBeVisible()
    const rows = screen.locator("[data-slot=schedule-row]")
    expect(await rows.count()).toBeGreaterThan(1)
    const top = () =>
      rows.first().evaluate((el) => el.getBoundingClientRect().y)
    const before = await top()
    release()
    await expect(screen).not.toHaveAttribute("aria-busy", "true")
    await expect(screen.locator("[data-schedule]")).toHaveCount(1)
    expect(await top()).toBe(before)
  })

  test("a phone screen has no horizontal scroll, in light and dark", async ({
    page,
  }) => {
    await serveSchedule(page, {
      schedules: [scheduleOf("echo-s0", "echo", HOUR)],
      unscheduled: ["ask-agent"],
      missed: [lateSlot],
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
      // The buttons are still there, by their names.
      await expect(
        page.locator("[data-schedule]").getByRole("button", { name: "Pause" })
      ).toBeVisible()
    }
  })
})

/* ------------------------------------------------------------------
   Machine
------------------------------------------------------------------ */

const GIB = 1024 ** 3
const MIB = 1024 ** 2

/** 24 hours of samples, one in 5 minutes, ending now. */
function samples(): ApiMachineSample[] {
  const end = Date.now()
  return Array.from({ length: 288 }, (_, i) => {
    const wave = Math.sin(i / 12)
    return {
      at: new Date(end - (287 - i) * 5 * MINUTE).toISOString(),
      load1: 1.4 + wave,
      freeMemoryBytes: (5 + wave) * GIB,
      diskFreeBytes: (60 - i / 20) * GIB,
      dbBytes: (150 + i / 8) * MIB,
      liveRuns: i % 3,
      queuedRuns: i % 5 === 0 ? 3 : 0,
    }
  })
}

function machineBody(over: Partial<MachineResponse> = {}): MachineResponse {
  return {
    at: new Date().toISOString(),
    cpu: { cpus: 12, load1: 1.42, load5: 1.3, load15: 1.1 },
    memory: {
      totalBytes: 16 * GIB,
      freeBytes: 5.1 * GIB,
      serviceBytes: 410 * MIB,
    },
    disk: { totalBytes: 512 * GIB, freeBytes: 46 * GIB },
    postgres: {
      up: true,
      version: "17.2",
      sizeBytes: 184 * MIB,
      connections: 6,
      maxConnections: 100,
    },
    runs: { live: 2, limit: 4 },
    queue: { queued: 3, oldestWaitSeconds: 12 },
    uptime: {
      startedAt: new Date(Date.now() - 4.3 * 3600_000).toISOString(),
      seconds: 4 * 3600 + 17 * 60,
    },
    version: "0.9.3",
    samples: samples(),
    ...over,
  }
}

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

    for (const card of [cpu, memory, live]) {
      const d = await card
        .locator("[data-sparkline] path")
        .first()
        .getAttribute("d")
      expect(d).toMatch(/^M[\d.]+ [\d.]+L/)
    }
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
    for (const card of [disk, db, queue, up]) {
      await expect(
        card.locator("[data-sparkline] path").first()
      ).toHaveAttribute("d", /^M/)
    }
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
    await expect(screen.locator("[data-card=postgres]")).toContainText("Down")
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
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await serveMachine(page, machineBody())
    await page.route(/\/api\/machine$/, async (route) => {
      await held
      await route.fallback()
    })
    await page.goto("/machine")
    const screen = page.locator("[data-screen=machine]")
    await expect(screen).toHaveAttribute("aria-busy", "true")
    await expect(screen).not.toContainText(/loading/i)
    await expect(screen.getByRole("heading", { name: "Machine" })).toBeVisible()
    const cards = screen.locator("[data-slot=machine-card]")
    expect(await cards.count()).toBe(7)
    const box = () =>
      cards.last().evaluate((el) => {
        const r = el.getBoundingClientRect()
        return { y: r.y, h: r.height }
      })
    const before = await box()
    release()
    await expect(screen.locator("[data-card=cpu]")).toBeVisible()
    await expect(screen).not.toHaveAttribute("aria-busy", "true")
    expect(await box()).toEqual(before)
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
    }
  })
})
