// What the audit specs share (a11y, no-blue, keyboard): every screen of the
// UI with data in it, in the two themes. The data comes from the fixtures
// that the other specs use (feed.ts and screens.ts), and the runs are real
// runs of the fake service, so no second seeding path exists.
import { expect, type APIRequestContext, type Page } from "@playwright/test"

import type { ScheduleResponse } from "../../platform/http/api-types"
import {
  history,
  serveAllRuns,
  serveHistory,
  serveStore,
  storeEntries,
  twoAgents,
} from "./feed"
import {
  HOUR,
  machineBody,
  notRun,
  ranLate,
  scheduleOf,
  serveScheduledAgents,
  timeZone,
} from "./screens"

export const baseURL = process.env.E2E_BASE_URL
export const origin = new URL(baseURL ?? "http://127.0.0.1").origin
export { timeZone }

export type Theme = "light" | "dark"
export const themes: Theme[] = ["light", "dark"]

export type Started = { id: string; number: number }
export type Ids = { waiting: Started; done: Started }

export async function startRun(
  request: APIRequestContext,
  agentId: string,
  input?: string
): Promise<Started> {
  const response = await request.post("/api/runs", {
    data: input === undefined ? { agentId } : { agentId, input },
    headers: { origin },
  })
  expect(response.status()).toBe(201)
  return ((await response.json()) as { run: Started }).run
}

/**
 * Ends a run that a spec started. The service is shared by every spec, and
 * a run that waits for an answer would stay in the lists of the others.
 * A run that has ended answers with an error, which is no fault here.
 */
export async function cancelRun(
  request: APIRequestContext,
  id: string
): Promise<void> {
  await request.post(`/api/runs/${id}/cancel`, { headers: { origin } })
}

/**
 * Two real runs of the fake service: `ask-agent` waits for an approval, and
 * `failing-tool` ends in a failure. The failed run is the finished run: it
 * ends in a few seconds and shows the retry buttons.
 */
export async function seedRuns(request: APIRequestContext): Promise<Ids> {
  const waiting = await startRun(request, "ask-agent")
  const done = await startRun(request, "failing-tool")
  return { waiting, done }
}

/** Fixed data for the screens that the fake service cannot fill. */
export async function seedScreens(page: Page): Promise<void> {
  await serveAllRuns(page, twoAgents("fixture-agent", "ask-agent"))
  await serveHistory(page, "ask-agent", history("ask-agent"))
  await serveStore(page, "ask-agent", storeEntries())
  const schedules = [
    scheduleOf("fixture-agent-s0", "fixture-agent", 2 * HOUR),
    scheduleOf("ask-agent-s0", "ask-agent", 5 * HOUR, { paused: true }),
  ]
  const unscheduled = await serveScheduledAgents(page, baseURL, schedules)
  const body: ScheduleResponse = {
    now: new Date().toISOString(),
    schedules,
    unscheduled,
    missed: [ranLate(schedules[0]!), notRun(schedules[0]!)],
  }
  await page.route(/\/api\/schedule$/, (route) => route.fulfill({ json: body }))
  await page.route(/\/api\/machine$/, (route) =>
    route.fulfill({ json: machineBody() })
  )
}

/** One screen of the UI: where it is, and what shows when its data is in. */
export type Screen = {
  name: string
  path: (ids: Ids) => string
  ready: string
  /** The phone approval screen is for a phone only. */
  widths: number[]
}

const both = [1280, 390]

export const screens: Screen[] = [
  { name: "home", path: () => "/", ready: "[data-screen=home]", widths: both },
  {
    name: "agent-runs",
    path: () => "/agents/ask-agent",
    ready: "[data-feed-entry]",
    widths: both,
  },
  {
    name: "agent-settings",
    path: () => "/agents/ask-agent?tab=settings",
    ready: "[data-screen=agent]",
    widths: both,
  },
  {
    name: "agent-store",
    path: () => "/agents/ask-agent?tab=store",
    ready: "text=last_sent_at",
    widths: both,
  },
  {
    name: "agent-source",
    path: () => "/agents/ask-agent?tab=source",
    ready: "[data-screen=agent]",
    widths: both,
  },
  {
    name: "run-waiting",
    path: ({ waiting }) => `/runs/${waiting.id}`,
    ready: "[data-slot=run-view]",
    widths: both,
  },
  {
    name: "run-failed",
    path: ({ done }) => `/runs/${done.id}`,
    ready: "[data-slot=run-view]",
    widths: both,
  },
  {
    name: "approve",
    path: ({ waiting }) => `/approve/${waiting.id}`,
    ready: "[data-screen=approve]",
    widths: [390],
  },
  {
    name: "runs",
    path: () => "/runs",
    ready: "[data-feed-entry]",
    widths: both,
  },
  {
    name: "schedule",
    path: () => "/schedule",
    ready: "[data-screen=schedule]",
    widths: both,
  },
  {
    name: "machine",
    path: () => "/machine",
    ready: "[data-screen=machine]",
    widths: both,
  },
  {
    name: "usage",
    path: () => "/usage",
    ready: "[data-screen=usage]",
    widths: both,
  },
]

/**
 * Waits for the transitions and the entry animations to end. An animation
 * that never ends (the pulse of a live run) is left out.
 */
export async function settle(page: Page): Promise<void> {
  const settled = await page.evaluate(async () => {
    const frame = () => new Promise((done) => requestAnimationFrame(done))
    // Base UI mounts a popup with data-starting-style (opacity 0, no
    // transition yet) and removes it in a later frame, through a React
    // update. Until then getAnimations() is empty, so a count of zero does
    // not mean the popup is in place. The marker shows that wait, and
    // data-ending-style shows the same wait for a popup that closes.
    const marked = "[data-starting-style], [data-ending-style]"
    for (let round = 0; round < 20; round++) {
      await frame()
      await frame()
      const pending = document
        .getAnimations()
        .filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime))
      if (pending.length === 0 && document.querySelector(marked) === null) {
        return true
      }
      await Promise.all(pending.map((a) => a.finished.catch(() => undefined)))
    }
    return false
  })
  // A scan of a page that still moves reads colors part way through a fade.
  expect(settled, "the page settles before the audit").toBe(true)
}

/** Opens the screen, waits for its data and for the layout to settle. */
export async function openScreen(
  page: Page,
  screen: Screen,
  ids: Ids
): Promise<void> {
  await page.goto(screen.path(ids))
  await expect(page.locator(screen.ready).first()).toBeVisible()
  // No skeleton stands on the page once the data is in.
  await expect(page.locator("[data-slot=skeleton]")).toHaveCount(0)
  await settle(page)
}
