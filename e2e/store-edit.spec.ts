// The editor of the Store tab, against the fake service: edit, add, delete,
// a parse error, a stale save, and the fix of a run that failed for an empty
// key. Each flow runs in light and dark, at a desktop and a phone width.
// Each test writes its own keys, so the tests can run at the same time.
import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

// The Store tabs of echo and ask-agent stay empty for other specs, so this
// file writes the stores of other agents.
const agent = "write-tool"

type StoreEntry = { key: string; value: unknown; updatedAt: string }

async function entries(
  request: APIRequestContext,
  agentId: string
): Promise<StoreEntry[]> {
  const response = await request.get(`/api/agents/${agentId}/store`)
  expect(response.status()).toBe(200)
  return ((await response.json()) as { entries: StoreEntry[] }).entries
}

async function entry(
  request: APIRequestContext,
  agentId: string,
  key: string
): Promise<StoreEntry | undefined> {
  return (await entries(request, agentId)).find((e) => e.key === key)
}

/** Writes a key as the CLI or another tab would. */
async function put(
  request: APIRequestContext,
  agentId: string,
  key: string,
  value: unknown
): Promise<void> {
  const current = await entry(request, agentId, key)
  const response = await request.post(`/api/agents/${agentId}/store`, {
    data: { key, value, expectedUpdatedAt: current?.updatedAt ?? null },
    headers: { origin },
  })
  expect(response.status()).toBe(200)
}

async function openStore(page: Page, agentId: string): Promise<Locator> {
  await page.goto(`/agents/${agentId}?tab=store`)
  const store = page.locator("[data-panel=store]")
  await expect(store).toContainText("Key-value store")
  return store
}

async function noHorizontalScroll(page: Page): Promise<void> {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth
  )
  expect(wide).toBe(false)
}

const looks = [
  { scheme: "light", width: 1280 },
  { scheme: "dark", width: 1280 },
  { scheme: "light", width: 390 },
  { scheme: "dark", width: 390 },
] as const

for (const { scheme, width } of looks) {
  const look = `${scheme}-${width}`

  test.describe(`${scheme}, ${width} px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: width < 500 ? 844 : 800 })
      await page.emulateMedia({ colorScheme: scheme })
    })

    test("a list of strings opens as one input per item, and a save shows the new time", async ({
      page,
      request,
    }) => {
      const key = `feeds-${look}`
      await put(request, agent, key, [
        "https://example.com/a.xml",
        "https://example.com/b.xml",
      ])
      const store = await openStore(page, agent)
      const row = store.locator(`[data-key="${key}"]`)
      await row.getByRole("button", { name: new RegExp(key) }).click()
      const editor = row.locator("[data-slot=store-editor]")
      const items = editor.getByRole("textbox", { name: /^Item / })
      await expect(items).toHaveCount(2)
      await expect(items.first()).toHaveValue("https://example.com/a.xml")
      // Nothing changed yet, so Save is off.
      const save = editor.getByRole("button", { name: "Save", exact: true })
      await expect(save).toBeDisabled()

      // A third item, then a move with the keyboard.
      await editor.getByRole("button", { name: "Add item" }).click()
      await expect(items).toHaveCount(3)
      await expect(items.nth(2)).toBeFocused()
      await items.nth(2).fill("example.com/c.xml")
      // An item that is not a URL in a list of URLs says so, and Save is off.
      await expect(editor).toContainText(
        "This item is not a URL. Start it with https:// or http://."
      )
      await expect(save).toBeDisabled()
      await items.nth(2).fill("https://example.com/c.xml")
      await expect(editor).not.toContainText("This item is not a URL.")
      await items.nth(2).press("Alt+ArrowUp")
      await expect(items.nth(1)).toHaveValue("https://example.com/c.xml")
      await expect(items.nth(1)).toBeFocused()
      await expect(editor.locator("[data-slot=store-meta]")).toHaveText(
        /^3 items, \d+ B\. The limit is 66 kB\.$/
      )
      await noHorizontalScroll(page)

      await save.click()
      await expect(row.locator("[data-slot=store-editor]")).toHaveCount(0)
      await expect(row).toHaveAttribute("data-saved", "true")
      await expect(row).toContainText("3 items")
      expect((await entry(request, agent, key))?.value).toEqual([
        "https://example.com/a.xml",
        "https://example.com/c.xml",
        "https://example.com/b.xml",
      ])
      // The tint goes after about 2 seconds.
      await expect(row).not.toHaveAttribute("data-saved", "true", {
        timeout: 4000,
      })
    })

    test("Add key makes a new key, and the key check stops a name that exists", async ({
      page,
      request,
    }) => {
      const key = `added-${look}`
      await put(request, agent, `taken-${look}`, 1)
      const store = await openStore(page, agent)
      await store.getByRole("button", { name: "Add key" }).click()
      const editor = store.locator("[data-slot=store-new]")
      const name = editor.getByRole("textbox", { name: "Key" })
      await expect(name).toBeFocused()
      // The Add key row hides while its editor is open.
      await expect(store.getByRole("button", { name: "Add key" })).toHaveCount(
        0
      )

      await name.fill(`taken-${look}`)
      await expect(editor).toContainText(
        "The store has this key. Open its row to change it."
      )
      const save = editor.getByRole("button", { name: "Save", exact: true })
      await expect(save).toBeDisabled()

      await name.fill(key)
      // A value that is not a list of strings: the raw view.
      await editor.getByRole("button", { name: "Raw JSON" }).click()
      const raw = editor.getByRole("textbox", { name: "Value" })
      await raw.fill('{ "max": 5 }')
      await expect(editor.locator("[data-slot=store-meta]")).toHaveText(
        "Valid JSON. An object with 1 field, 9 B. The limit is 66 kB."
      )
      // List is off: the value is not a list of strings.
      await expect(editor.getByRole("button", { name: "List" })).toBeDisabled()
      await noHorizontalScroll(page)
      await save.click()

      const row = store.locator(`[data-key="${key}"]`)
      await expect(row).toHaveAttribute("data-saved", "true")
      await expect(row).toContainText('{"max":5}')
      expect((await entry(request, agent, key))?.value).toEqual({ max: 5 })
    })

    test("a delete asks once and names the key", async ({ page, request }) => {
      const key = `gone-${look}`
      await put(request, agent, key, "old")
      const store = await openStore(page, agent)
      const row = store.locator(`[data-key="${key}"]`)
      await row.getByRole("button", { name: new RegExp(key) }).click()
      const editor = row.locator("[data-slot=store-editor]")
      await editor.getByRole("button", { name: "Delete key" }).click()

      const confirm = editor.locator("[data-slot=store-confirm]")
      await expect(confirm).toHaveText(
        new RegExp(`Delete ${key}\\? The value is lost\\.`)
      )
      // The value is locked while the footer asks.
      await expect(
        editor.getByRole("textbox", { name: "Value" })
      ).toBeDisabled()
      // Cancel keeps the key.
      await confirm.getByRole("button", { name: "Cancel" }).click()
      await expect(confirm).toHaveCount(0)

      await editor.getByRole("button", { name: "Delete key" }).click()
      await confirm.getByRole("button", { name: "Delete key" }).click()
      await expect(row).toHaveCount(0)
      expect(await entry(request, agent, key)).toBeUndefined()
    })

    test("a parse error marks its place and stops the save", async ({
      page,
      request,
    }) => {
      const key = `parse-${look}`
      await put(request, agent, key, { a: 1 })
      const store = await openStore(page, agent)
      const row = store.locator(`[data-key="${key}"]`)
      await row.getByRole("button", { name: new RegExp(key) }).click()
      const editor = row.locator("[data-slot=store-editor]")
      const raw = editor.getByRole("textbox", { name: "Value" })
      await raw.fill('[\n  "a"\n  "b"\n]')
      await expect(editor.locator("[data-slot=store-meta]")).toHaveText(
        "Not valid JSON. Line 3, column 3: a comma is missing before this item."
      )
      await expect(raw).toHaveAttribute("aria-invalid", "true")
      await expect(editor.locator("mark")).toHaveText('"')
      const save = editor.getByRole("button", { name: "Save", exact: true })
      await expect(save).toBeDisabled()
      await expect(editor.getByRole("button", { name: "List" })).toBeDisabled()

      // A value over the size limit marks the field and stops the save too.
      await raw.fill(JSON.stringify({ big: "x".repeat(70_000) }))
      await expect(editor.locator("[data-slot=store-meta]")).toHaveText(
        "The value is 70,010 bytes. The limit is 65,536 bytes. Remove 4,474 bytes."
      )
      await expect(raw).toHaveAttribute("aria-invalid", "true")
      await expect(save).toBeDisabled()

      // The fix makes it a list of strings, so List turns on.
      await raw.fill('["a", "b"]')
      await expect(editor.locator("mark")).toHaveCount(0)
      await editor.getByRole("button", { name: "List" }).click()
      await expect(editor.getByRole("textbox", { name: /^Item / })).toHaveCount(
        2
      )
      await noHorizontalScroll(page)
      await save.click()
      await expect(row).toHaveAttribute("data-saved", "true")
      expect((await entry(request, agent, key))?.value).toEqual(["a", "b"])
    })

    test("a save after another write says so, and a second save replaces it", async ({
      page,
      request,
    }) => {
      const key = `stale-${look}`
      await put(request, agent, key, ["https://example.com/one.xml"])
      const store = await openStore(page, agent)
      const row = store.locator(`[data-key="${key}"]`)
      await row.getByRole("button", { name: new RegExp(key) }).click()
      const editor = row.locator("[data-slot=store-editor]")
      await editor
        .getByRole("textbox", { name: "Item 1" })
        .fill("https://example.com/mine.xml")

      // Another writer changes the key while the editor is open.
      await put(request, agent, key, ["https://example.com/theirs.xml"])
      const save = editor.getByRole("button", { name: "Save", exact: true })
      await save.click()
      const stale = editor.locator("[data-slot=store-stale]")
      await expect(stale).toContainText(
        `The key "${key}" changed after you opened it. Your value is not saved.`
      )
      // The draft stays.
      await expect(editor.getByRole("textbox", { name: "Item 1" })).toHaveValue(
        "https://example.com/mine.xml"
      )
      expect((await entry(request, agent, key))?.value).toEqual([
        "https://example.com/theirs.xml",
      ])
      await noHorizontalScroll(page)

      // A second save replaces the new value on purpose.
      await save.click()
      await expect(row).toHaveAttribute("data-saved", "true")
      expect((await entry(request, agent, key))?.value).toEqual([
        "https://example.com/mine.xml",
      ])
    })

    test("Load the new value takes the write of the other writer", async ({
      page,
      request,
    }) => {
      const key = `load-${look}`
      await put(request, agent, key, "one")
      const store = await openStore(page, agent)
      const row = store.locator(`[data-key="${key}"]`)
      await row.getByRole("button", { name: new RegExp(key) }).click()
      const editor = row.locator("[data-slot=store-editor]")
      const raw = editor.getByRole("textbox", { name: "Value" })
      await raw.fill('"mine"')
      await put(request, agent, key, "theirs")
      await editor.getByRole("button", { name: "Save", exact: true }).click()
      await editor.getByRole("button", { name: "Load the new value" }).click()
      await expect(raw).toHaveValue('"theirs"')
      await expect(editor.locator("[data-slot=store-stale]")).toHaveCount(0)
    })
  })
}

test("a run that failed for an empty key opens that key in the Store, ready to fill", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const response = await request.post("/api/runs", {
    data: { agentId: "failing-tool", input: "no-result" },
    headers: { origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  await page.goto(`/runs/${run.id}`)
  const card = page.locator("[data-slot=retry-actions]")
  await expect(card).toHaveAttribute("data-failure-kind", "result")
  // The command stays for the terminal.
  await expect(card.locator("[data-slot=fix-command] code")).toHaveText(
    "bun run store set failing-tool feeds '[...]'"
  )
  await card.getByRole("link", { name: "Add feeds in Store" }).click()

  await expect(page).toHaveURL(/\/agents\/failing-tool\?tab=store$/)
  const store = page.locator("[data-panel=store]")
  const editor = store.locator("[data-slot=store-editor]")
  const item = editor.getByRole("textbox", { name: "Item 1" })
  await expect(item).toBeFocused()
  await expect(item).toHaveAttribute(
    "placeholder",
    "https://example.com/feed.xml"
  )
  await expect(editor.getByRole("textbox", { name: "Key" })).toHaveValue(
    "feeds"
  )
  await item.fill("https://example.com/feed.xml")
  await editor.getByRole("button", { name: "Save", exact: true }).click()
  const row = store.locator('[data-key="feeds"]')
  await expect(row).toHaveAttribute("data-saved", "true")
  await expect(row).toContainText('["https://example.com/feed.xml"]')
  expect((await entry(request, "failing-tool", "feeds"))?.value).toEqual([
    "https://example.com/feed.xml",
  ])
})

// web/src/api/store-edit.ts sets the most items that open in the list view
// from this check: at 390 x 844, with the key as the first row, the whole
// editor of 8 feed URLs of a usual length shows with no scroll. A longer list
// opens as raw JSON.
test("at phone size, the longest list that opens as a list fits on the screen", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  // 41 characters, near the 42 of a usual feed URL. Each one has two lines.
  const urls = (n: number) =>
    Array.from(
      { length: n },
      (_, i) =>
        `https://example.com/blog/feeds/${String(i + 1).padStart(2, "0")}/rss.xml`
    )
  // "a-list" sorts first, so its row is the top row of the store.
  await put(request, "slow-tool", "a-list", urls(8))
  const store = await openStore(page, "slow-tool")
  await store.locator('[data-key="a-list"] button').first().click()
  const editor = store.locator("[data-slot=store-editor]")
  await expect(editor.getByRole("textbox", { name: /^Item / })).toHaveCount(8)
  const bottom = await editor.evaluate((e) => e.getBoundingClientRect().bottom)
  expect(bottom).toBeLessThanOrEqual(844)
  await expect(
    editor.getByRole("button", { name: "Save", exact: true })
  ).toBeInViewport()

  await put(request, "slow-tool", "a-list", urls(9))
  await page.reload()
  await store.locator('[data-key="a-list"] button').first().click()
  await expect(editor.locator("[data-slot=store-raw]")).toBeVisible()
  await expect(editor.getByRole("button", { name: "List" })).toHaveAttribute(
    "aria-pressed",
    "false"
  )
})
