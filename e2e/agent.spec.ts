import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test"

import { history, serveHistory } from "./support/feed"

// The global setup publishes the address of the service (e2e/support).
const baseURL = process.env.E2E_BASE_URL
test.use({ baseURL })

const origin = new URL(baseURL ?? "http://127.0.0.1").origin

const runUrl =
  /\/runs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// The agent of the fixed history (see e2e/support/feed.ts). The fake service
// has it, with no runs of its own.
const agent = "fixture-agent"

async function startRun(
  request: APIRequestContext,
  agentId: string,
  input?: string
): Promise<string> {
  const response = await request.post("/api/runs", {
    data: input === undefined ? { agentId } : { agentId, input },
    headers: { origin },
  })
  expect(response.status()).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  return run.id
}

async function waitForState(
  request: APIRequestContext,
  runId: string,
  state: string
) {
  await expect
    .poll(
      async () => {
        const response = await request.get(`/api/runs/${runId}`)
        const { run } = (await response.json()) as { run: { state: string } }
        return run.state
      },
      { timeout: 25_000 }
    )
    .toBe(state)
}

function parts(page: Page) {
  const screen = page.locator("[data-screen=agent]")
  return {
    screen,
    counts: screen.locator("[data-slot=runs-counts]"),
    card: screen.locator("[data-slot=runs-feed-card]"),
    chip: (filter: string) => screen.locator(`[data-filter=${filter}]`),
  }
}

/** The words of the counts, such as "19 runs". */
async function chipWords(page: Page): Promise<string[]> {
  const texts = await parts(page)
    .counts.locator("[data-filter]")
    .allInnerTexts()
  return texts.map((text) => text.replace(/\s+/g, " ").trim())
}

test("the Runs tab shows the counts, then the feed by day", async ({
  page,
}) => {
  await serveHistory(page, agent, history(agent))
  await page.goto(`/agents/${agent}`)
  const { screen, card, chip } = parts(page)
  await expect(screen.getByRole("tab", { name: "Runs" })).toHaveAttribute(
    "aria-selected",
    "true"
  )

  // The counts cover all runs. The count of all runs is the active one. The
  // tab shows before the runs load, so the read repeats until the counts come.
  await expect
    .poll(() => chipWords(page))
    .toEqual([
      "19 runs",
      "14 passed",
      "1 failed",
      "1 waiting",
      "1 live",
      "1 queued",
      "1 cancelled",
      "1 missed",
    ])
  await expect(chip("all")).toHaveAttribute("aria-pressed", "true")

  // A missed slot is an entry with its reason.
  const missed = card.locator("[data-feed-missed]")
  await expect(missed).toHaveCount(1)
  await expect(missed).toContainText("No run. The schedule was missed")
  await expect(missed).toContainText(
    "The service was down. 1 slot fell outside the catch-up window."
  )
})

test.describe("a tab open past midnight", () => {
  test.use({ timezoneId: "Etc/UTC" })

  test("moves its day heads on", async ({ page }) => {
    const evening = Date.UTC(2026, 10, 27, 23, 59, 40)
    await page.clock.install({ time: evening })
    await serveHistory(page, agent, history(agent, evening))
    await page.goto(`/agents/${agent}`)
    const card = parts(page).card
    await expect(card.getByText("Today, Fri 27 Nov")).toBeVisible()
    await page.clock.fastForward(90_000)
    await expect(card.getByText("Yesterday, Fri 27 Nov")).toBeVisible()
    await expect(card.getByText("Today, Fri 27 Nov")).toHaveCount(0)
  })
})

test("a count filters the feed through the filter of the service", async ({
  page,
}) => {
  const queries = await serveHistory(page, agent, history(agent))
  await page.goto(`/agents/${agent}`)
  const { card, chip } = parts(page)
  await expect(card.locator("[data-feed-fold]")).toHaveCount(2)
  const all = await chipWords(page)
  // The first load asks for no filter.
  expect(queries.every((query) => query.get("filter") === null)).toBe(true)

  // "passed": the folds and the passed runs, and nothing else.
  await chip("succeeded").click()
  await expect(chip("succeeded")).toHaveAttribute("aria-pressed", "true")
  await expect(chip("all")).toHaveAttribute("aria-pressed", "false")
  await expect(card.locator("[data-feed-entry]")).toHaveCount(7)
  await expect(
    card.locator("[data-feed-entry]:not([data-state=succeeded])")
  ).toHaveCount(0)
  await expect(card.locator("[data-feed-fold]")).toHaveCount(2)
  await expect(card.locator("[data-feed-queued]")).toHaveCount(0)
  await expect(card.locator("[data-feed-missed]")).toHaveCount(0)
  expect(queries.some((query) => query.get("filter") === "succeeded")).toBe(
    true
  )
  // The counts cover all runs, so the filter does not change them.
  expect(await chipWords(page)).toEqual(all)

  // "missed": only the missed slot.
  await chip("missed").click()
  await expect(card.locator("[data-feed-missed]")).toHaveCount(1)
  await expect(card.locator("[data-feed-entry]")).toHaveCount(0)
  await expect(card.locator("[data-feed-fold]")).toHaveCount(0)
  expect(queries.some((query) => query.get("filter") === "missed")).toBe(true)

  // "queued": only the queued run.
  await chip("queued").click()
  await expect(card.locator("[data-feed-queued]")).toHaveCount(1)
  await expect(card.locator("[data-feed-missed]")).toHaveCount(0)
  expect(queries.some((query) => query.get("filter") === "queued")).toBe(true)

  // A second click on the active count shows all runs again.
  await chip("queued").click()
  await expect(chip("all")).toHaveAttribute("aria-pressed", "true")
  await expect(card.locator("[data-feed-fold]")).toHaveCount(2)
  await expect(card.locator("[data-feed-entry]")).toHaveCount(11)
})

test("older runs load on demand, and a filter finds a run of an older page", async ({
  page,
}) => {
  // Pages of 8 runs: the cancelled run #10 is on the second page.
  const queries = await serveHistory(page, agent, history(agent), 8)
  await page.goto(`/agents/${agent}`)
  const { screen, card, chip } = parts(page)
  // The first page ends at run #12.
  await expect(card.locator("[data-feed-fold]")).toContainText("#12 to #14")
  // The summary says which runs it covers while older runs are not loaded.
  await expect(screen.locator("[data-slot=runs-summary]")).toContainText(
    "in the newest 8 runs"
  )
  const older = card.getByRole("button", { name: "Load older runs" })
  await older.click()
  await expect(
    card.locator("[data-feed-entry][data-state=cancelled]")
  ).toHaveCount(1)
  expect(queries.some((query) => query.get("before") === "12")).toBe(true)
  // The missed slot came with the first page. It is older than the cancelled
  // run of the second page, so it now sits under that run.
  const order = await card
    .locator("[data-feed-entry], [data-feed-fold], [data-feed-missed]")
    .evaluateAll((rows) =>
      rows.map((row) =>
        row.hasAttribute("data-feed-missed")
          ? "missed"
          : (row.getAttribute("data-state") ?? "fold")
      )
    )
  expect(order.indexOf("missed")).toBe(order.indexOf("cancelled") + 1)
  expect(order.lastIndexOf("fold")).toBe(order.indexOf("missed") + 1)

  // A new page load, then the filter "cancelled": the first page holds no
  // cancelled run, so the older pages load until one shows.
  await page.reload()
  await expect(card.locator("[data-feed-fold]")).toContainText("#12 to #14")
  await chip("cancelled").click()
  const cancelled = card.locator("[data-feed-entry]")
  await expect(cancelled).toHaveCount(1)
  await expect(cancelled).toHaveAttribute("data-state", "cancelled")
  await expect(cancelled).toContainText("#10")
})

test("with the service: the failed count filters the feed, and Retry starts a new run", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000)
  // failing-tool fails at step 4.
  const failedRun = await startRun(request, "failing-tool")
  await waitForState(request, failedRun, "failed")

  await page.goto("/agents/failing-tool")
  const { card, chip } = parts(page)
  const entry = card.locator(`[data-feed-entry="${failedRun}"]`)
  await expect(entry).toHaveAttribute("data-state", "failed")
  const retry = entry.getByRole("button", { name: "Retry from step 4" })
  await expect(retry).toBeVisible()

  // The count asks the service for the failed runs only.
  const filtered = page.waitForRequest((sent) => {
    const url = new URL(sent.url())
    return (
      url.pathname === "/api/agents/failing-tool/runs" &&
      url.searchParams.get("filter") === "failed"
    )
  })
  await chip("failed").click()
  await filtered
  await expect(chip("failed")).toHaveAttribute("aria-pressed", "true")
  await expect(entry).toBeVisible()
  await expect(
    card.locator("[data-feed-entry]:not([data-state=failed])")
  ).toHaveCount(0)
  await expect(card.locator("[data-feed-queued]")).toHaveCount(0)

  // Retry starts a new run and opens it.
  await retry.click()
  await expect(page).toHaveURL(runUrl)
  expect(page.url()).not.toContain(failedRun)
})

test("a tab waits for its own data only", async ({ page }) => {
  // The runs never come. The other tabs do not need them.
  await page.route("**/api/agents/ask-agent/runs?*", () => {})
  const { screen } = parts(page)
  await page.goto("/agents/ask-agent?tab=settings")
  await expect(screen.locator("[data-slot=agent-settings]")).toBeVisible()
  await expect(screen.locator("[data-panel=policy] [data-tool]")).toHaveCount(4)
  // The card of the trigger needs the last runs. It holds their place.
  await expect(
    screen.locator("[data-panel=trigger] [data-value=typical]")
  ).toHaveText("")
  await expect(screen).not.toContainText(/loading/i)

  await screen.getByRole("tab", { name: "Source" }).click()
  await expect(page).toHaveURL(/\/agents\/ask-agent\?tab=source$/)
  await expect(screen.locator("[data-slot=agent-source]")).toContainText(
    'id: "ask-agent"'
  )
  await screen.getByRole("tab", { name: "Store" }).click()
  await expect(screen.locator("[data-panel=store]")).toContainText("0 keys")
  // The Runs tab shows its skeleton while its runs load.
  await screen.getByRole("tab", { name: "Runs" }).click()
  await expect(page).toHaveURL(/\/agents\/ask-agent$/)
  await expect(screen.locator("[data-slot=runs-feed-skeleton]")).toBeVisible()
})
