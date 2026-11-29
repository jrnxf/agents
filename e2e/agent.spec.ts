import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test"

import { history, serveHistory, serveStore, storeEntries } from "./support/feed"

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

  // The counts cover all runs. The count of all runs is the active one.
  expect(await chipWords(page)).toEqual([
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
  await expect(screen.locator("[data-slot=runs-summary]")).toContainText(
    /median \d+m \d\ds\s*·\s*\$\d+\.\d\d in total/
  )

  // The feed is in groups by day, newest first.
  await expect(card.getByText(/^Today, \w{3} \d+ \w{3}$/)).toBeVisible()
  const entries = card.locator(
    "[data-feed-entry], [data-feed-queued], [data-feed-fold], [data-feed-missed]"
  )
  // 19 runs: 7 of them are in two folds, so 12 stand alone. One missed slot.
  await expect(entries).toHaveCount(15)

  // An entry shows the result first, then state, number and title, and the
  // duration and the cost at the right.
  const passed = card.locator("[data-feed-entry]", {
    hasText: "Saved the note weekly-plan",
  })
  await expect(passed).toHaveAttribute("data-state", "succeeded")
  await expect(passed).toContainText("Passed")
  await expect(passed).toContainText("#15")
  await expect(passed).toContainText("Check the notes, round 15")
  await expect(passed).toContainText("1m 44s")
  await expect(passed).toContainText("$0.07")
  await expect(passed.getByRole("link")).toHaveAttribute(
    "href",
    /\/runs\/00000000-0000-4000-8000-000000000015$/
  )

  // A queued run looks like a scheduled entry with its reason.
  const queued = card.locator("[data-feed-queued]")
  await expect(queued).toHaveCount(1)
  await expect(queued).toContainText("Queued")
  await expect(queued).toContainText("#19")
  await expect(queued).toContainText("Waits for a free slot or for budget.")
  await expect(queued.locator("[data-state-icon=scheduled]")).toBeVisible()

  // A missed slot is an entry with its reason.
  const missed = card.locator("[data-feed-missed]")
  await expect(missed).toHaveCount(1)
  await expect(missed).toContainText("No run. The schedule was missed")
  await expect(missed).toContainText(
    "The service was down. 1 slot fell outside the catch-up window."
  )
})

test("a live run counts its duration up, with no new data", async ({
  page,
}) => {
  await serveHistory(page, agent, history(agent))
  await page.goto(`/agents/${agent}`)
  const live = parts(page).card.locator("[data-run]", { hasText: "#18" })
  const duration = () =>
    live.innerText().then((text) => /\d+m \d\ds/.exec(text)?.[0] ?? "")
  const before = await duration()
  expect(before).toMatch(/^3m /)
  await expect.poll(duration).not.toBe(before)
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

test("three passed runs with one fold label are one line that opens", async ({
  page,
}) => {
  await serveHistory(page, agent, history(agent))
  await page.goto(`/agents/${agent}`)
  const { card } = parts(page)
  const folds = card.locator("[data-feed-fold]")
  await expect(folds).toHaveCount(2)

  // The fold over four days: its runs do not show until it opens.
  const days = folds.nth(0)
  const toggle = days.getByRole("button", { name: /4 runs, nothing changed/ })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(days).toContainText("All passed")
  await expect(days).toContainText("#11 to #14")
  await expect(days).toContainText("one each day")
  await expect(days.locator("[data-run]")).toHaveCount(0)
  await expect(card.getByText(/^\d+ \w{3} to \d+ \w{3}$/)).toBeVisible()

  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  const runs = days.locator("[data-run]")
  await expect(runs).toHaveCount(4)
  await expect(runs.first()).toContainText("Read 4 notes. Nothing changed")
  await expect(runs.first()).toContainText("#14")
  await expect(runs.last()).toContainText("#11")
  await toggle.click()
  await expect(days.locator("[data-run]")).toHaveCount(0)

  // The fold of one day shows the hours of its runs.
  const hour = folds.nth(1)
  await expect(hour).toContainText("3 runs, no new note")
  await expect(hour).toContainText("#7 to #9")
  await expect(hour).toContainText(/\d\d:\d\d to \d\d:\d\d/)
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

test("the feed card is as tall as its runs, and scrolls when they are taller", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await serveHistory(page, agent, history(agent))
  await page.goto(`/agents/${agent}`)
  const { card, chip } = parts(page)
  await expect(card.locator("[data-feed-fold]")).toHaveCount(2)

  // All runs are taller than the tab: the card ends in the window and
  // scrolls inside. The page does not scroll.
  const tall = await card.evaluate((el) => ({
    scrolls: el.scrollHeight > el.clientHeight + 1,
    bottom: el.getBoundingClientRect().bottom,
    page:
      el.ownerDocument.documentElement.scrollHeight <=
      el.ownerDocument.documentElement.clientHeight,
  }))
  expect(tall.scrolls).toBe(true)
  expect(tall.bottom).toBeLessThanOrEqual(800)
  expect(tall.page).toBe(true)

  // One failed run: the card ends under it and leaves the rest empty.
  await chip("failed").click()
  await expect(card.locator("[data-feed-entry]")).toHaveCount(1)
  const short = await card.evaluate((el) => ({
    scrolls: el.scrollHeight > el.clientHeight + 1,
    height: el.getBoundingClientRect().height,
  }))
  expect(short.scrolls).toBe(false)
  expect(short.height).toBeLessThan(240)
})

test("a failed run is open with its retry button, and a waiting run shows Review", async ({
  page,
}) => {
  await serveHistory(page, agent, history(agent))
  await page.goto(`/agents/${agent}`)
  const { card } = parts(page)

  const failed = card.locator("[data-feed-entry][data-state=failed]")
  await expect(failed).toHaveCount(1)
  await expect(failed).toContainText(
    "demo.read_note returned 502 Bad Gateway at step 3"
  )
  await expect(failed).toContainText("Failed")
  const box = failed.locator("[data-feed-open=failed]")
  await expect(box).toBeVisible()
  await expect(box).toContainText("The run stopped at step 3")
  await expect(
    box.getByRole("button", { name: "Retry from step 3" })
  ).toBeVisible()

  const waiting = card.locator("[data-feed-entry][data-state=waiting]")
  await expect(waiting).toHaveCount(1)
  await expect(waiting).toContainText("Waiting for approval")
  const review = waiting
    .locator("[data-feed-open=waiting]")
    .getByRole("link", { name: "Review" })
  await expect(review).toBeVisible()
  await expect(review).toHaveAttribute(
    "href",
    /\/runs\/00000000-0000-4000-8000-000000000017$/
  )

  // A passed, a live and a cancelled run stay closed.
  await expect(card.locator("[data-feed-open]")).toHaveCount(2)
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
  // failing-tool fails at step 4. ask-agent asks first, so its run waits.
  const failedRun = await startRun(request, "failing-tool")
  const waitingRun = await startRun(request, "ask-agent")
  await waitForState(request, failedRun, "failed")
  await waitForState(request, waitingRun, "waiting")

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

  // The waiting run of the other agent is open with Review, which opens it.
  await page.goto("/agents/ask-agent")
  const waiting = card.locator(`[data-feed-entry="${waitingRun}"]`)
  await expect(waiting).toHaveAttribute("data-state", "waiting")
  await waiting.getByRole("link", { name: "Review" }).click()
  await expect(page).toHaveURL(new RegExp(`/runs/${waitingRun}$`))
  await request.post(`/api/runs/${waitingRun}/cancel`, { headers: { origin } })
})

test("the tabs are pills with no line under them, and the URL keeps the tab", async ({
  page,
}) => {
  await page.goto("/agents/ask-agent")
  const { screen } = parts(page)
  const tabs = screen.getByRole("tab")
  await expect(tabs).toHaveText(["Runs", "Settings", "Store", "Source"])

  // The list is one pill: a filled box with round corners. No border is
  // under it, and none is on the row that holds it.
  const look = await screen
    .locator("[data-slot=tabs-list]")
    .evaluate((list) => {
      const view = list.ownerDocument.defaultView!
      const own = view.getComputedStyle(list)
      const row = view.getComputedStyle(list.parentElement!)
      return {
        radius: parseFloat(own.borderTopLeftRadius),
        filled: own.backgroundColor !== "rgba(0, 0, 0, 0)",
        listBorder: own.borderBottomWidth,
        rowBorder: row.borderBottomWidth,
      }
    })
  expect(look.radius).toBeGreaterThan(0)
  expect(look.filled).toBe(true)
  expect(look.listBorder).toBe("0px")
  expect(look.rowBorder).toBe("0px")

  await screen.getByRole("tab", { name: "Settings" }).click()
  await expect(page).toHaveURL(/\/agents\/ask-agent\?tab=settings$/)
  await expect(screen.locator("[data-slot=agent-settings]")).toBeVisible()

  // A reload opens the same tab.
  await page.reload()
  await expect(screen.getByRole("tab", { name: "Settings" })).toHaveAttribute(
    "aria-selected",
    "true"
  )
  await expect(screen.locator("[data-slot=agent-settings]")).toBeVisible()

  // The Runs tab is the default and has no value in the URL.
  await screen.getByRole("tab", { name: "Runs" }).click()
  await expect(page).toHaveURL(/\/agents\/ask-agent$/)
  await expect(screen.locator("[data-slot=runs-feed]")).toBeVisible()
})

test("the Settings tab has full-width cards for trigger, policy, model and budget, and tools", async ({
  page,
}) => {
  await page.goto("/agents/ask-agent?tab=settings")
  const { screen } = parts(page)
  const panel = (id: string) => screen.locator(`[data-panel=${id}]`)

  const trigger = panel("trigger")
  await expect(trigger).toContainText("Trigger and schedule")
  await expect(trigger).toContainText("Manual start")
  await expect(trigger).toContainText(
    'You start it with the input "Recording", which is optional.'
  )
  await expect(trigger.locator("[data-value=next]")).toContainText(
    /When you start it|Running now|Waiting for you|Queued/
  )
  await expect(trigger.locator("[data-value=typical]")).toContainText(
    /about \d+ (s|min)|No finished run yet/
  )

  const policy = panel("policy")
  await expect(policy).toContainText("Approval policy")
  await expect(policy).toContainText("3 of 4 tools ask")
  await expect(policy.locator("[data-tool]")).toHaveCount(4)
  const read = policy.locator('[data-tool="demo.read_note"]')
  await expect(read).toHaveAttribute("data-rule", "auto")
  await expect(read).toContainText("Read only")
  await expect(read).toContainText("Runs alone")
  const save = policy.locator('[data-tool="demo.save_note"]')
  await expect(save).toHaveAttribute("data-rule", "ask")
  await expect(save).toContainText("Writes")
  await expect(save).toContainText("Asks first")

  const budget = panel("budget")
  await expect(budget).toContainText("Model and budget")
  await expect(budget).toContainText("plan limits")
  await expect(budget).toContainText(
    "claude-haiku-5-5 on Claude Max plan limits"
  )
  await expect(budget.locator("[data-value=used]")).toContainText(
    /^\$\d+\.\d{2,3} in (this plan window|the last 7 days), estimate$/
  )
  await expect(budget).toContainText("budget: $5.00 each week")
  await expect(budget).toContainText("the agent asks you before it goes on")
  await expect(budget.getByRole("meter")).toBeVisible()

  const tools = panel("tools")
  await expect(tools).toContainText("Tools and MCP servers")
  await expect(tools).toContainText("1 server")
  const server = tools.locator("[data-server=demo]")
  await expect(server).toContainText("add_event, read_note, save_note")
  await expect(server).toContainText("4 tools")

  // Each card is as wide as the tab, and the cards are in one column.
  const boxes = await screen
    .locator("[data-slot=agent-settings]")
    .evaluate((grid) => ({
      width: grid.getBoundingClientRect().width,
      cards: [...grid.children].map((card) => {
        const box = card.getBoundingClientRect()
        return { width: box.width, top: box.top, bottom: box.bottom }
      }),
    }))
  expect(boxes.cards).toHaveLength(4)
  for (const [index, card] of boxes.cards.entries()) {
    expect(card.width).toBe(boxes.width)
    const before = boxes.cards[index - 1]
    if (before) expect(card.top).toBeGreaterThan(before.bottom)
  }

  // An agent with no tools says so.
  await page.goto("/agents/webhook-agent?tab=settings")
  await expect(panel("trigger")).toContainText("Webhook")
  await expect(panel("policy")).toContainText("no tools")
  await expect(panel("tools")).toContainText("The agent has no tools.")
})

test("the Store tab lists the keys of the agent, each closed", async ({
  page,
}) => {
  // The store of the fake service is empty.
  await page.goto("/agents/echo?tab=store")
  const { screen } = parts(page)
  const store = screen.locator("[data-panel=store]")
  await expect(store).toContainText("Key-value store")
  await expect(store).toContainText("0 keys")
  await expect(store.locator("[data-slot=store-empty]")).toBeVisible()

  // Fixed keys: each has its value in one line and the time of its write.
  await serveStore(page, agent, storeEntries())
  await page.goto(`/agents/${agent}?tab=store`)
  await expect(store).toContainText("4 keys")
  await expect(store.locator("[data-key]")).toHaveCount(4)
  const sent = store.locator("[data-key=last_sent_at]")
  await expect(sent).toContainText('"2026-01-01T07:04:12Z"')
  await expect(sent).toContainText(/\d\d:\d\d/)
  // A long value shows its kind and its size.
  await expect(store.locator("[data-key=seen_ids]")).toContainText(
    /1,284 items, \d+ kB/
  )
  await expect(screen).toContainText("The values stay between runs.")
  // The rows are closed: no field shows until a row or Add key opens one
  // (e2e/store-edit.spec.ts).
  await expect(
    screen.locator("[data-tab=store]").locator("input, textarea")
  ).toHaveCount(0)
  await expect(
    screen.locator("[data-tab=store]").getByRole("button", { name: "Add key" })
  ).toBeVisible()
})

test("the Source tab is read only and does not wrap its lines", async ({
  page,
}) => {
  // A narrow window, so lines of the file are wider than the code block.
  await page.setViewportSize({ width: 900, height: 700 })
  await page.goto("/agents/ask-agent?tab=source")
  const { screen } = parts(page)
  const source = screen.locator("[data-slot=agent-source]")
  await expect(source).toContainText("agents/ask-agent.ts")
  await expect(source).toContainText('id: "ask-agent"')

  const code = source.locator("[data-slot=code-block-content]")
  await expect(code).not.toHaveAttribute("data-wrap")
  await expect(
    source.getByRole("button", { name: "Wrap lines" })
  ).toHaveAttribute("aria-pressed", "false")
  const layout = await code.evaluate((pre) => {
    const panel = pre.closest("[data-tab=source]")
    const root = pre.ownerDocument.documentElement
    const line = pre.querySelector("[data-slot=code-block-code] > *")
    return {
      whiteSpace:
        pre.ownerDocument.defaultView!.getComputedStyle(pre).whiteSpace,
      lineHeight: line?.getBoundingClientRect().height ?? 0,
      lines: pre.querySelectorAll("[data-slot=code-block-code] > *").length,
      codeHeight: pre.querySelector("code")?.getBoundingClientRect().height,
      // The long lines scroll inside the code block only.
      codeScrolls: pre.scrollWidth > pre.clientWidth,
      panelScrolls: panel!.scrollWidth > panel!.clientWidth,
      pageScrolls: root.scrollWidth > root.clientWidth,
    }
  })
  expect(layout.whiteSpace).toBe("pre")
  expect(layout.codeScrolls).toBe(true)
  expect(layout.panelScrolls).toBe(false)
  expect(layout.pageScrolls).toBe(false)
  // No line takes two rows: the code is as tall as its lines.
  expect(layout.codeHeight).toBeCloseTo(layout.lineHeight * layout.lines, 0)

  // Read only: the file is not a field.
  await expect(
    source.locator("textarea, input, [contenteditable=true]")
  ).toHaveCount(0)
})

test("a placeholder agent shows that it is not set up, and the steps to set it up", async ({
  page,
}) => {
  await page.goto("/agents/fixture-placeholder")
  const { screen } = parts(page)
  await expect(screen).toHaveAttribute("data-kind", "placeholder")
  const empty = screen.locator("[data-slot=agent-not-set-up]")
  await expect(empty).toContainText("fixture-placeholder is not set up yet")
  await expect(empty).toContainText("A placeholder for the registry tests.")
  await expect(empty).toContainText(
    "Define it in agents/fixture-placeholder.ts. It shows here after the next deploy."
  )
  await expect(empty).toContainText("It is second in the build order.")
  // A placeholder has no tabs and no feed.
  await expect(screen.getByRole("tab")).toHaveCount(0)
  await expect(screen.locator("[data-slot=runs-feed]")).toHaveCount(0)
})

test("the skeleton has the shape of the page, and nothing moves when the runs come", async ({
  page,
}) => {
  const data = history(agent)
  // The runs come late, so the skeleton of the route shows.
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await serveHistory(page, agent, data)
  await page.route(`**/api/agents/${agent}/runs?*`, async (route) => {
    await held
    await route.fallback()
  })
  await page.goto(`/agents/${agent}`)
  const { screen, card } = parts(page)
  const skeleton = screen.locator("[data-slot=runs-feed-skeleton]")
  await expect(skeleton).toBeVisible()
  await expect(screen).toHaveAttribute("aria-busy", "true")
  await expect(screen).not.toContainText(/loading/i)
  // The tabs are the real ones, so they do not move.
  await expect(screen.getByRole("tab")).toHaveText([
    "Runs",
    "Settings",
    "Store",
    "Source",
  ])
  const box = (selector: string) =>
    screen.locator(selector).evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width }
    })
  const before = {
    tabs: await box("[data-slot=tabs-list]"),
    card: await box("[data-slot=runs-feed-skeleton] > :last-child"),
  }

  release()
  await expect(card.locator("[data-feed-fold]")).toHaveCount(2)
  await expect(skeleton).toHaveCount(0)
  expect(await box("[data-slot=tabs-list]")).toEqual(before.tabs)
  expect(await box("[data-slot=runs-feed-card]")).toEqual(before.card)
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
  await expect(screen.locator("[data-slot=agent-source]")).toContainText(
    'id: "ask-agent"'
  )
  await screen.getByRole("tab", { name: "Store" }).click()
  await expect(screen.locator("[data-panel=store]")).toContainText("0 keys")
  // The Runs tab shows its skeleton while its runs load.
  await screen.getByRole("tab", { name: "Runs" }).click()
  await expect(screen.locator("[data-slot=runs-feed-skeleton]")).toBeVisible()
})

test("the Store and the Source skeletons hold the place of their rows", async ({
  page,
}) => {
  const { screen } = parts(page)
  const box = (selector: string) =>
    screen
      .locator(selector)
      .first()
      .evaluate((el) => {
        const rect = el.getBoundingClientRect()
        return { x: rect.x, y: rect.y, height: rect.height }
      })
  // Holds the answers of one path until `release` runs.
  const hold = async (path: string) => {
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(path, async (route) => {
      await held
      await route.fallback()
    })
    return () => release()
  }

  await serveStore(page, agent, storeEntries())
  const releaseStore = await hold(`**/api/agents/${agent}/store`)
  await page.goto(`/agents/${agent}?tab=store`)
  await expect(screen.locator("[data-slot=store-skeleton]")).toBeVisible()
  const storeBefore = {
    panel: await box("[data-panel=store]"),
    row: await box("[data-panel=store] li"),
  }
  releaseStore()
  await expect(screen.locator("[data-key]")).toHaveCount(4)
  expect(await box("[data-panel=store]")).toEqual(
    expect.objectContaining({ x: storeBefore.panel.x, y: storeBefore.panel.y })
  )
  expect(await box("[data-panel=store] li")).toEqual(storeBefore.row)

  const releaseSource = await hold("**/api/agents/ask-agent/source")
  await page.goto("/agents/ask-agent?tab=source")
  const skeleton = "[data-slot=agent-source-skeleton]"
  await expect(screen.locator(skeleton)).toBeVisible()
  const sourceBefore = {
    header: await box(`${skeleton} [data-slot=code-block-header]`),
    title: await box(`${skeleton} [data-slot=code-block-title] > :first-child`),
    line: await box(`${skeleton} > :last-child > *`),
  }
  releaseSource()
  const source = "[data-slot=agent-source]"
  await expect(screen.locator(source)).toContainText('id: "ask-agent"')
  expect(await box(`${source} [data-slot=code-block-header]`)).toEqual(
    sourceBefore.header
  )
  expect(await box(`${source} [data-slot=code-block-title] svg`)).toEqual(
    sourceBefore.title
  )
  // A line of the code is as tall as a line of the skeleton, at its place.
  const line = await box(`${source} [data-slot=code-block-line-content]`)
  expect(line.y).toBeCloseTo(sourceBefore.line.y, 0)
  expect(line.height).toBeCloseTo(sourceBefore.line.height, 0)
})

test("each other tab has a skeleton in its own shape", async ({ page }) => {
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  // The agent comes late, so the route shows the skeleton of the open tab.
  await page.route("**/api/agents/echo", async (route) => {
    await held
    await route.fallback()
  })
  const { screen } = parts(page)
  for (const [tab, slot] of [
    ["settings", "settings-skeleton"],
    ["store", "store-skeleton"],
    ["source", "agent-source-skeleton"],
  ]) {
    await page.goto(`/agents/echo?tab=${tab}`)
    await expect(screen.locator(`[data-slot=${slot}]`)).toBeVisible()
    await expect(screen).not.toContainText(/loading/i)
  }
  // The Settings skeleton has the four cards with their heads.
  await page.goto("/agents/echo?tab=settings")
  const cards = screen.locator("[data-slot=settings-skeleton] [data-panel]")
  await expect(cards).toHaveCount(4)
  release()
  await expect(screen.locator("[data-slot=agent-settings]")).toBeVisible()
  await expect(screen.locator("[data-slot=settings-skeleton]")).toHaveCount(0)
})
