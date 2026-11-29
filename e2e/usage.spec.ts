import { expect, test } from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

test("a failed usage read leaves a plain Usage row, not a skeleton for ever", async ({
  page,
}) => {
  // The query tries again a few times, with a longer pause each time. The
  // clock jumps over the pauses.
  await page.clock.install()
  await page.route("**/api/usage", (route) =>
    route.fulfill({ status: 500, json: { error: "down" } })
  )
  await page.goto("/")
  const ring = page.locator("[data-slot=usage-ring]")
  await expect(async () => {
    await page.clock.fastForward(8000)
    await expect(ring).toHaveText("-", { timeout: 500 })
  }).toPass()
  await expect(ring.locator("svg")).toHaveCount(0)
  await expect(ring.locator("[data-slot=skeleton]")).toHaveCount(0)
})
