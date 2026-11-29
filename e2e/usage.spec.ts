import { expect, test, type Page } from "@playwright/test"
import type { UsageResponse } from "../platform/http/api-types"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

const day = 86_400_000

// A fixed answer, so the numbers are exact. The real service gives its own
// numbers, which other tests change with their runs.
function usageBody(capUsd: number | null): UsageResponse {
  const now = Date.now()
  const iso = (ms: number) => new Date(ms).toISOString()
  return {
    plan: {
      windows: [
        {
          name: "seven_day",
          utilization: 0.57,
          status: "allowed",
          resetsAt: iso(now + 3 * day),
          sampledAt: iso(now - 60_000),
          expired: false,
        },
      ],
      ceiling: 0.9,
      agentShare: {
        spentUsd: 14,
        capUsd,
        costIsEstimate: true,
        periodStart: iso(now - 4 * day),
        periodEnd: iso(now + 3 * day),
        periodFollowsPlan: true,
      },
      source: "rate_limit_event",
    },
    api: {
      monthlyCreditUsd: 100,
      spentUsd: 6.42,
      costIsEstimate: true,
      periodStart: iso(
        Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)
      ),
      periodEnd: iso(
        Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1)
      ),
    },
    budgets: [
      {
        agentId: "ask-agent",
        pool: "plan",
        period: "week",
        limitUsd: 5,
        atBudget: "ask",
        spentUsd: 3.5,
        costIsEstimate: true,
        periodStart: iso(now - 4 * day),
        periodEnd: iso(now + 3 * day),
        periodFollowsPlan: true,
      },
      {
        agentId: "echo",
        pool: "api",
        period: "month",
        limitUsd: 5,
        atBudget: "queue",
        spentUsd: 1,
        costIsEstimate: true,
        periodStart: iso(now - 4 * day),
        periodEnd: iso(now + 20 * day),
        periodFollowsPlan: false,
      },
    ],
  }
}

async function serveUsage(page: Page, capUsd: number | null) {
  await page.route("**/api/usage", (route) =>
    route.fulfill({ json: usageBody(capUsd) })
  )
}

test("the Usage row shows the agent plan percent and a popover on hover", async ({
  page,
}) => {
  await serveUsage(page, 20)
  await page.goto("/")
  const row = page.locator("[data-nav=usage]")
  const ring = row.locator("[data-slot=usage-ring]")
  await expect(ring).toHaveText("70%")
  // The old card at the foot of the sidebar is gone.
  await expect(page.getByText("Plan window")).toHaveCount(0)

  const box = await row.boundingBox()
  expect(box?.height).toBe(32)

  await row.hover()
  const popover = page.locator("[data-panel=usage-popover]")
  await expect(popover).toBeVisible()
  await expect(popover).toContainText("Agents on the plan")
  await expect(popover).toContainText("$14.00 of $20.00")
  await expect(popover).toContainText("resets")
  await expect(popover).toContainText("57%, safety stop at 90%")
  await expect(popover).toContainText("$6.42 of $100.00")

  await page.mouse.move(700, 400)
  await expect(popover).toBeHidden()
  expect((await row.boundingBox())?.height).toBe(32)
})

test("the popover opens on keyboard focus", async ({ page }) => {
  await serveUsage(page, 20)
  await page.goto("/")
  await expect(page.locator("[data-slot=usage-ring]")).toHaveText("70%")
  await page.keyboard.press("Tab")
  await page.locator("[data-nav=usage]").focus()
  await expect(page.locator("[data-panel=usage-popover]")).toContainText(
    "$14.00 of $20.00"
  )
})

test("with no cap the ring is the account week against the safety stop", async ({
  page,
}) => {
  await serveUsage(page, null)
  await page.goto("/")
  // 57% of the account against a stop at 90% is 63% of the way to the stop.
  await expect(page.locator("[data-slot=usage-ring]")).toHaveText("63%")
  await page.locator("[data-nav=usage]").hover()
  const popover = page.locator("[data-panel=usage-popover]")
  await expect(popover).toContainText(
    "No agent share cap is set. Set AGENT_PLAN_USD_PER_WEEK."
  )
  await expect(popover).toContainText("57%, safety stop at 90%")

  await page.locator("[data-nav=usage]").click()
  await expect(page.locator("[data-panel=plan-window]")).toContainText(
    "No agent share cap is set. Set AGENT_PLAN_USD_PER_WEEK."
  )
})

test("the Usage screen shows the plan dollars, the API dollars and each budget", async ({
  page,
}) => {
  await serveUsage(page, 20)
  await page.goto("/usage")
  const screen = page.locator("[data-screen=usage]")
  await expect(screen).toContainText("Agents $14.00 of $20.00")

  const plan = page.locator("[data-panel=plan-window]")
  await expect(plan).toContainText("70%")
  await expect(plan).toContainText("$14.00 of the $20.00 cap")
  const api = page.locator("[data-panel=api-credits]")
  await expect(api).toContainText("$6.42")
  await expect(api).toContainText("of $100.00")
  await expect(page.locator("[data-panel=safety-stop]")).toContainText(
    "at 90% of a window. The account is at 57% of the 7-day window."
  )

  const ask = page.locator("[data-budget=ask-agent]")
  await expect(ask).toContainText("$3.50")
  await expect(ask).toContainText("of $5.00 each week")
  await expect(page.locator("[data-budget=echo]")).toContainText(
    "of $5.00 each month"
  )
})

test("the real service gives the Usage screen its cap and its budgets", async ({
  page,
}) => {
  await page.goto("/usage")
  await expect(page.locator("[data-panel=plan-window]")).toContainText(
    "cap, at API prices"
  )
  await expect(page.locator("[data-panel=api-credits]")).toContainText(
    "of $100.00"
  )
  await expect(page.locator("[data-budget=ask-agent]")).toBeVisible()
  await expect(page.locator("[data-slot=usage-ring]")).toContainText("%")
})

test("a failed usage read leaves a plain Usage row, not a skeleton for ever", async ({
  page,
}) => {
  await page.route("**/api/usage", (route) =>
    route.fulfill({ status: 500, json: { error: "down" } })
  )
  await page.goto("/")
  const ring = page.locator("[data-slot=usage-ring]")
  // The query tries again a few times before it gives up.
  await expect(ring).toHaveText("-", { timeout: 20_000 })
  await expect(ring.locator("svg")).toHaveCount(0)
  await expect(ring.locator("[data-slot=skeleton]")).toHaveCount(0)
})

test("a cost under one cent shows its third digit on the Usage screen", async ({
  page,
}) => {
  await page.route("**/api/usage", (route) => {
    const body = usageBody(20)
    const [first] = body.budgets
    if (first !== undefined) first.spentUsd = 0.004
    return route.fulfill({ json: body })
  })
  await page.goto("/usage")
  await expect(page.locator("[data-budget=ask-agent]")).toContainText("$0.004")
})
