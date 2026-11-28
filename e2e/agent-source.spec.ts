import { expect, test } from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

test("the file path opens the Source tab with the file of the agent", async ({
  page,
}) => {
  await page.goto("/agents/echo")
  const link = page.locator("[data-slot=agent-source-link]")
  await expect(link).toHaveText("agents/echo.ts")
  await link.click()

  await expect(page.getByRole("tab", { name: "Source" })).toHaveAttribute(
    "aria-selected",
    "true"
  )
  const source = page.locator("[data-slot=agent-source]")
  await expect(source).toContainText("agents/echo.ts")
  // The text is the definition file, so it holds the id of the agent.
  await expect(source).toContainText('id: "echo"')

  const wrap = source.getByRole("button", { name: "Wrap lines" })
  await expect(wrap).toHaveAttribute("aria-pressed", "false")
  await wrap.click()
  await expect(
    source.getByRole("button", { name: "Do not wrap lines" })
  ).toHaveAttribute("aria-pressed", "true")
  await expect(source.getByRole("button", { name: "Download" })).toBeVisible()
})
