// The editor of the Store tab, against the fake service: edit, add, delete,
// a stale save, and the fix of a run that failed for an empty key.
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

test("a list of strings opens as one input per item, and a save shows the new time", async ({
  page,
  request,
}) => {
  const key = "feeds"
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
  // An item that is not a URL in a list of URLs: a save says so, puts the
  // caret in the item and saves nothing.
  await save.click()
  await expect(editor).toContainText(
    "This item is not a URL. Start it with https:// or http://."
  )
  await expect(items.nth(2)).toBeFocused()
  expect((await entry(request, agent, key))?.value).toHaveLength(2)
  await items.nth(2).fill("https://example.com/c.xml")
  await expect(editor).not.toContainText("This item is not a URL.")
  await items.nth(2).press("Alt+ArrowUp")
  await expect(items.nth(1)).toHaveValue("https://example.com/c.xml")
  await expect(items.nth(1)).toBeFocused()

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

test("Add key asks for the type first, and the key check stops a name that exists", async ({
  page,
  request,
}) => {
  const key = "added"
  await put(request, agent, "taken", 1)
  const store = await openStore(page, agent)
  await store.getByRole("button", { name: "Add key" }).click()
  const editor = store.locator("[data-slot=store-new]")
  const name = editor.getByRole("textbox", { name: "Key" })
  await expect(name).toBeFocused()
  // The Add key row hides while its editor is open.
  await expect(store.getByRole("button", { name: "Add key" })).toHaveCount(0)

  // A save with a taken name and no type says both, and saves nothing.
  await name.fill("taken")
  const save = editor.getByRole("button", { name: "Save", exact: true })
  await save.click()
  await expect(editor).toContainText(
    "The store has this key. Open its row to change it."
  )
  await expect(editor).toContainText("Pick a type for the value.")
  await expect(name).toBeFocused()

  await name.fill(key)
  const types = editor.getByRole("group", { name: "Type of the value" })
  await types.getByRole("button", { name: "Object" }).click()
  await expect(types).toHaveCount(0)
  await expect(
    editor.getByRole("textbox", { name: "Name of field 1" })
  ).toBeFocused()
  // The rows hold strings. A number goes in the JSON input.
  await editor.getByRole("button", { name: "Edit as JSON" }).click()
  const json = editor.getByRole("textbox", { name: "Value as JSON" })
  await expect(json).toBeFocused()
  await json.fill('{ "max": 5 }')
  await expect(
    editor.getByRole("button", { name: "Edit as rows" })
  ).toBeDisabled()
  await save.click()

  const row = store.locator(`[data-key="${key}"]`)
  await expect(row).toHaveAttribute("data-saved", "true")
  await expect(row).toContainText('{"max":5}')
  expect((await entry(request, agent, key))?.value).toEqual({ max: 5 })
})

test("a delete asks once and names the key", async ({ page, request }) => {
  const key = "gone"
  await put(request, agent, key, "old")
  const store = await openStore(page, agent)
  const row = store.locator(`[data-key="${key}"]`)
  await row.getByRole("button", { name: new RegExp(key) }).click()
  const editor = row.locator("[data-slot=store-editor]")
  await editor.getByRole("button", { name: "Delete key" }).click()

  const confirm = page.getByRole("alertdialog")
  await expect(confirm).toHaveAccessibleName(`Delete ${key}?`)
  await expect(confirm).toContainText("The value is lost.")
  // Cancel keeps the key.
  await confirm.getByRole("button", { name: "Cancel" }).click()
  await expect(confirm).toHaveCount(0)

  await editor.getByRole("button", { name: "Delete key" }).click()
  await confirm.getByRole("button", { name: "Delete key" }).click()
  await expect(row).toHaveCount(0)
  expect(await entry(request, agent, key)).toBeUndefined()
})

test("a save after another write says so, a second save replaces it, and Load the new value takes it", async ({
  page,
  request,
}) => {
  const key = "stale"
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

  // A second save replaces the new value on purpose.
  await save.click()
  await expect(row).toHaveAttribute("data-saved", "true")
  expect((await entry(request, agent, key))?.value).toEqual([
    "https://example.com/mine.xml",
  ])

  // Open the row again. Another write, then Load the new value takes it in
  // place of the draft.
  await row.getByRole("button", { name: new RegExp(key) }).click()
  await editor
    .getByRole("textbox", { name: "Item 1" })
    .fill("https://example.com/again.xml")
  await put(request, agent, key, ["https://example.com/latest.xml"])
  await save.click()
  await expect(stale).toBeVisible()
  await editor.getByRole("button", { name: "Load the new value" }).click()
  await expect(editor.getByRole("textbox", { name: "Item 1" })).toHaveValue(
    "https://example.com/latest.xml"
  )
  await expect(stale).toHaveCount(0)
})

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
