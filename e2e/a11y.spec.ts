import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

import {
  baseURL,
  openScreen,
  screens,
  cancelRun,
  seedRuns,
  seedScreens,
  settle,
  themes,
  timeZone,
  type Ids,
  type Theme,
} from "./support/audit"

test.use({ baseURL, timezoneId: timeZone })

// WCAG 2.2 AA, as the spec asks (section 7, criterion 25). No rule is off.
const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]

async function scan(page: Page, label: string) {
  const result = await new AxeBuilder({ page }).withTags(tags).analyze()
  const found = result.violations.map((violation) => ({
    rule: violation.id,
    impact: violation.impact,
    nodes: violation.nodes.map((node) => ({
      target: node.target.join(" "),
      summary: node.failureSummary?.split("\n").slice(0, 3).join(" | "),
    })),
  }))
  expect(found, `${label} has axe violations`).toEqual([])
}

let ids: Ids
test.beforeAll(async ({ playwright }) => {
  const request = await playwright.request.newContext({ baseURL })
  ids = await seedRuns(request)
  await request.dispose()
})
test.afterAll(async ({ playwright }) => {
  const request = await playwright.request.newContext({ baseURL })
  await cancelRun(request, ids.waiting.id)
  await request.dispose()
})

for (const theme of themes) {
  test.describe(`${theme} theme`, () => {
    test.use({ colorScheme: theme as Theme })

    for (const screen of screens) {
      for (const width of screen.widths) {
        test(`${screen.name} at ${width} px has no violation`, async ({
          page,
        }) => {
          await seedScreens(page)
          await page.setViewportSize({ width, height: 844 })
          await openScreen(page, screen, ids)
          await scan(page, `${screen.name} at ${width} px`)
        })
      }
    }

    test("the command menu has no violation", async ({ page }) => {
      await seedScreens(page)
      await openScreen(page, screens[0]!, ids)
      await page.keyboard.press("ControlOrMeta+k")
      await expect(page.getByRole("dialog")).toBeVisible()
      await expect(page.getByRole("option").first()).toBeVisible()
      await settle(page)
      await scan(page, "the command menu")
    })

    test("the start dialog has no violation", async ({ page }) => {
      await seedScreens(page)
      await openScreen(page, screens[0]!, ids)
      await page.getByRole("button", { name: "Start a run" }).click()
      await expect(page.getByRole("dialog")).toBeVisible()
      await settle(page)
      await scan(page, "the start dialog")
    })

    test("the sidebar sheet at 390 px has no violation", async ({ page }) => {
      await seedScreens(page)
      await page.setViewportSize({ width: 390, height: 844 })
      await openScreen(page, screens[0]!, ids)
      await page.getByRole("button", { name: /menu/i }).first().click()
      await expect(page.locator("[data-slot=sidebar-sheet]")).toBeVisible()
      await settle(page)
      await scan(page, "the sidebar sheet")
    })
  })
}
