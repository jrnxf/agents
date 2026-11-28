import { expect, test, type Page } from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

const button = '[data-slot="notifications-button"]'

// The fake service has no VAPID keys, so its own key route gives null. A test
// that needs a key answers the route itself.
async function answerKey(page: Page, publicKey: string | null) {
  await page.route("**/api/push/key", (route) =>
    route.fulfill({ json: { publicKey } })
  )
}

// A 65 byte uncompressed P-256 point has this base64url shape. The test never
// subscribes, so the bytes need only decode.
const sampleKey =
  "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U"

test("the manifest is served and says standalone", async ({
  page,
  request,
}) => {
  const response = await request.get("/manifest.webmanifest")
  expect(response.ok()).toBe(true)
  const manifest = (await response.json()) as { display: string }
  expect(manifest.display).toBe("standalone")
  await page.goto("/")
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    "/manifest.webmanifest"
  )
})

test("the service worker is served as a script and always shows a push", async ({
  request,
}) => {
  const response = await request.get("/sw.js")
  expect(response.ok()).toBe(true)
  expect(response.headers()["content-type"]).toContain("javascript")
  const text = await response.text()
  expect(text).toContain("showNotification")
  expect(text).toContain("notificationclick")
})

test("the page registers the service worker", async ({ page }) => {
  await page.goto("/")
  const scope = await page.evaluate(
    "navigator.serviceWorker.ready.then((registration) => registration.scope)"
  )
  expect(scope).toBe(`${baseURL}/`)
})

test("the button is hidden when push is off", async ({ page }) => {
  await answerKey(page, null)
  await page.goto("/")
  await expect(page.locator('[data-slot="sidebar"]').first()).toBeVisible()
  await expect(page.locator(button)).toHaveCount(0)
  await expect(page.locator('[data-slot="notifications-note"]')).toHaveCount(0)
  // No empty bordered strip at the foot of the sidebar.
  await expect(page.locator('[data-slot="sidebar-foot"]')).toHaveCount(0)
})

test("the button shows when the service has a key", async ({ page }) => {
  // Headless Chromium starts with the permission denied.
  await page.addInitScript(
    'Object.defineProperty(Notification, "permission", { get: () => "default" })'
  )
  await answerKey(page, sampleKey)
  await page.goto("/")
  await expect(page.locator(button).first()).toHaveText("Turn on notifications")
})

test("a refused permission is explained", async ({ page }) => {
  await answerKey(page, sampleKey)
  await page.addInitScript(
    `Object.defineProperty(Notification, "permission", { get: () => "default" });
     Notification.requestPermission = () => Promise.resolve("denied")`
  )
  await page.goto("/")
  await page.locator(button).first().click()
  await expect(
    page.locator('[data-slot="notifications-note"]').first()
  ).toContainText("blocked")
})

test("the button explains itself in a browser with no push", async ({
  page,
}) => {
  await answerKey(page, sampleKey)
  await page.addInitScript("delete window.PushManager")
  await page.goto("/")
  await expect(
    page.locator('[data-slot="notifications-note"]').first()
  ).toContainText("Home Screen")
})
