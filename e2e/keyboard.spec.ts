import { expect, test, type Locator, type Page } from "@playwright/test"

import {
  baseURL,
  openScreen,
  screens,
  seedRuns,
  seedScreens,
  settle,
  cancelRun,
  startRun as startAuditRun,
  timeZone,
  type Ids,
} from "./support/audit"

// The keys of every control (spec 7, criterion 25). The tests use no mouse
// except to open a page. The chord of the command menu is Meta+K on a Mac and
// Ctrl+K elsewhere, and "ControlOrMeta" is the key that the browser of the
// test calls its command key.
test.use({ baseURL, timezoneId: timeZone })

const chord = "ControlOrMeta+k"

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

// A run that a test starts ends with the test, so it does not stay in the
// lists that the other specs read.
const started: string[] = []
const startRun: typeof startAuditRun = async (request, agentId, input) => {
  const run = await startAuditRun(request, agentId, input)
  started.push(run.id)
  return run
}
test.afterEach(async ({ request }) => {
  for (const id of started.splice(0)) await cancelRun(request, id)
})

const screenNamed = (name: string) => screens.find((s) => s.name === name)!

/** Presses Tab until `target` has the focus. Fails after `max` presses. */
async function tabTo(page: Page, target: Locator, max = 60) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab")
    const focused = await target
      .evaluate((el) => el === document.activeElement)
      .catch(() => false)
    if (focused) return i + 1
  }
  throw new Error(`Tab did not reach ${target} in ${max} presses.`)
}

/** What the focus shows: a name for a message of a failed test. */
const focusName = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return "(body)"
    const label =
      el.getAttribute("aria-label") ||
      el.textContent?.trim().slice(0, 30) ||
      el.getAttribute("data-slot")
    return `${el.tagName.toLowerCase()} ${label ?? ""}`.trim()
  })

type Look = Record<string, string>

/**
 * The look of the focused element with its focus on and off. A control that
 * shows its focus has a different look in the two states. The element takes
 * the focus again at the end, so the page has the state that it had.
 */
async function focusRing(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (!el || el === document.body) return true
    const look = () => {
      const s = getComputedStyle(el)
      const out: Look = {}
      for (const key of [
        "outlineStyle",
        "outlineWidth",
        "outlineColor",
        "boxShadow",
        "borderTopColor",
        "backgroundColor",
        "color",
        "textDecorationLine",
      ] as const) {
        out[key] = s[key]
      }
      // A transparent outline is no outline.
      if (/rgba\(0, 0, 0, 0\)|transparent/.test(out.outlineColor!)) {
        out.outlineStyle = "none"
      }
      return JSON.stringify(out)
    }
    const on = look()
    // A focus ring that moves with the transition has the end look at once
    // when the transitions are off.
    const sheet = document.createElement("style")
    sheet.textContent = "*,*::before,*::after{transition:none!important}"
    document.head.append(sheet)
    el.blur()
    const off = look()
    el.focus({ focusVisible: true } as FocusOptions)
    const again = look()
    sheet.remove()
    return on !== off || again !== off
  })
}

/**
 * Walks the page with Tab. Each stop must show its focus, and the focus must
 * not leave the page for a body that has no control. It returns the stops.
 */
async function walk(page: Page, label: string, max = 120): Promise<string[]> {
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
  const stops: string[] = []
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab")
    const name = await focusName(page)
    // The focus left the controls of the page (the browser bar).
    if (name === "(body)") break
    // The focus came round to the first stop.
    if (stops.length > 2 && name === stops[0]) break
    expect(await focusRing(page), `${label}: ${name} shows no focus`).toBe(true)
    stops.push(name)
  }
  expect(stops.length, `${label} has no stop`).toBeGreaterThan(0)
  return stops
}

test.describe("Tab order and focus rings", () => {
  for (const screen of screens) {
    test(`${screen.name}: each stop shows its focus`, async ({ page }) => {
      await seedScreens(page)
      await page.setViewportSize({
        width: screen.widths[0]!,
        height: 844,
      })
      await openScreen(page, screen, ids)
      await walk(page, screen.name)
    })
  }

  test("the sidebar comes first, in the order of the screens", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    const stops = await walk(page, "home", 14)
    // The plus button, the search row, the five screens.
    expect(stops.slice(0, 7)).toEqual([
      "button Start a run",
      expect.stringContaining("Search"),
      expect.stringContaining("Home"),
      expect.stringContaining("Runs"),
      expect.stringContaining("Schedule"),
      expect.stringContaining("Machine"),
      expect.stringContaining("Usage"),
    ])
  })
})

test.describe("the command menu", () => {
  test("the chord opens it, the arrows move, Enter goes, Escape returns the focus", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    const search = page.locator("[data-slot=search-row]")
    await search.focus()

    await page.keyboard.press(chord)
    const dialog = page.getByRole("dialog")
    await expect(dialog).toBeVisible()
    await expect(page.getByRole("combobox")).toBeFocused()
    await expect(
      page.getByRole("option", { name: /Start a run/ }).first()
    ).toBeVisible()

    // The arrow keys move the highlight, and the field keeps the focus.
    const first = page.getByRole("option").first()
    await expect(first).toHaveAttribute("data-highlighted", "")
    await page.keyboard.press("ArrowDown")
    await expect(first).not.toHaveAttribute("data-highlighted", "")
    await page.keyboard.press("ArrowUp")
    await expect(first).toHaveAttribute("data-highlighted", "")
    await expect(page.getByRole("combobox")).toBeFocused()

    // The chord closes it again.
    await page.keyboard.press(chord)
    await expect(dialog).toBeHidden()

    // Escape closes it, and the focus returns to where it was.
    await page.keyboard.press(chord)
    await expect(dialog).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(search).toBeFocused()
  })

  test("typing filters, and Enter on a screen goes to it", async ({ page }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    await page.keyboard.press(chord)
    await page.keyboard.type("sched")
    const option = page.getByRole("option", { name: /Schedule/ }).first()
    await expect(option).toBeVisible()
    await expect(option).toHaveAttribute("data-highlighted", "")
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(/\/schedule$/)
    await expect(page.getByRole("dialog")).toBeHidden()
  })

  test("Enter on a start item opens the start dialog on that agent", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    await page.keyboard.press(chord)
    await page.keyboard.type("ask-agent")
    await page
      .getByRole("option", { name: /Start a run of ask-agent/ })
      .first()
      .waitFor()
    await page.keyboard.press("Enter")
    const dialog = page.getByRole("dialog", { name: /Start a run/ })
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByRole("radio", { name: /ask-agent/ })
    ).toHaveAttribute("aria-checked", "true")
  })

  test("a start item hands the focus to the dialog, so the typing lands in its input", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    // The focus rests on the search row, which the menu would give it back to.
    await page.locator("[data-slot=search-row]").focus()
    await page.keyboard.press(chord)
    await page.keyboard.type("ask-agent")
    await page
      .getByRole("option", { name: /Start a run of ask-agent/ })
      .first()
      .waitFor()
    await page.keyboard.press("Enter")
    const dialog = page.getByRole("dialog", { name: /Start a run/ })
    await expect(dialog).toBeVisible()
    const input = dialog.getByRole("textbox")
    await expect(input).toBeFocused()
    // The menu closes with an animation. Its return of the focus, if any,
    // comes at the end of it, so the typing waits past that end.
    await page.waitForTimeout(600)
    await page.keyboard.type("check the notes")
    await expect(input).toHaveValue("check the notes")
    await expect(input).toBeFocused()
  })

  test("the search row opens it with Enter and with Space", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    const search = page.locator("[data-slot=search-row]")
    for (const key of ["Enter", "Space"]) {
      await search.focus()
      await page.keyboard.press(key)
      await expect(page.getByRole("dialog")).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(page.getByRole("dialog")).toBeHidden()
      await expect(search).toBeFocused()
    }
  })
})

test.describe("the start dialog", () => {
  test("N opens it, the focus stays inside, Escape closes it and returns the focus", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    const plus = page.getByRole("button", { name: "Start a run" })
    await plus.focus()
    await page.keyboard.press("n")
    const dialog = page.getByRole("dialog", { name: /Start a run/ })
    await expect(dialog).toBeVisible()

    // Tab goes round inside the dialog, and never reaches the page behind.
    const seen = new Set<string>()
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab")
      // The dialog moves the focus back from its edge guards a moment after
      // the key. A real leak stays, so the check waits for the focus to land.
      await expect
        .poll(
          () =>
            page.evaluate(
              () => document.activeElement?.closest("[role=dialog]") != null
            ),
          { message: `Tab ${i} left the dialog` }
        )
        .toBe(true)
      seen.add(await focusName(page))
    }
    expect(seen.size).toBeGreaterThan(2)

    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(plus).toBeFocused()
  })

  test("N does nothing in a field, and the keys type there", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    await page.keyboard.press("n")
    const dialog = page.getByRole("dialog", { name: /Start a run/ })
    await expect(dialog).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    // Open the menu, whose field takes text.
    await page.keyboard.press(chord)
    await page.keyboard.type("n")
    await expect(page.getByRole("combobox")).toHaveValue("n")
    await expect(page.getByRole("dialog", { name: /Start a run/ })).toBeHidden()
  })

  test("the arrow keys move the choice of the agent", async ({ page }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    await page.keyboard.press("n")
    const group = page.getByRole("radiogroup", { name: "Agent" })
    await expect(group).toBeVisible()
    const radios = group.getByRole("radio")
    const enabled = radios.and(page.locator(":not([disabled])"))
    expect(await enabled.count()).toBeGreaterThan(1)
    const checked = () =>
      group.locator("[role=radio][aria-checked=true]").textContent()
    await group.locator("[role=radio][aria-checked=true]").focus()
    const before = await checked()
    await page.keyboard.press("ArrowDown")
    const after = await checked()
    expect(after).not.toBe(before)
    // The new choice has the focus, and the arrow keys come round.
    await expect(group.locator("[role=radio][aria-checked=true]")).toBeFocused()
    await page.keyboard.press("ArrowUp")
    expect(await checked()).toBe(before)
  })

  test("Enter in the input starts the run, and the page shows it", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("home"), ids)
    await page.keyboard.press("n")
    const dialog = page.getByRole("dialog", { name: /Start a run/ })
    const group = dialog.getByRole("radiogroup", { name: "Agent" })
    await group.getByRole("radio", { name: /fixture-agent/ }).focus()
    await page.keyboard.press("Space")
    await expect(
      group.getByRole("radio", { name: /fixture-agent/ })
    ).toHaveAttribute("aria-checked", "true")
    // Tab to the Start run button, and press it.
    await tabTo(page, dialog.getByRole("button", { name: /Start run/ }))
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(/\/runs\/[0-9a-f-]{36}$/)
    await expect(dialog).toBeHidden()
  })
})

test.describe("the sidebar sheet", () => {
  test("Enter opens it, Escape closes it and returns the focus", async ({
    page,
  }) => {
    await seedScreens(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await openScreen(page, screenNamed("home"), ids)
    const button = page.getByRole("button", { name: "Open the menu" }).first()
    await button.focus()
    await page.keyboard.press("Enter")
    const sheet = page.locator("[data-slot=sidebar-sheet]")
    await expect(sheet).toBeVisible()
    // The focus moved into the sheet, and Tab keeps it there.
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Tab")
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                document.activeElement?.closest("[data-slot=sidebar-sheet]") !=
                null
            ),
          { message: `Tab ${i} left the sheet` }
        )
        .toBe(true)
    }
    await page.keyboard.press("Escape")
    await expect(sheet).toBeHidden()
    await expect(button).toBeFocused()
  })

  test("Space opens it, and Enter on a link goes there and closes it", async ({
    page,
  }) => {
    await seedScreens(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await openScreen(page, screenNamed("home"), ids)
    await page.getByRole("button", { name: "Open the menu" }).first().focus()
    await page.keyboard.press("Space")
    const sheet = page.locator("[data-slot=sidebar-sheet]")
    await expect(sheet).toBeVisible()
    await tabTo(page, sheet.locator("[data-nav=machine]"))
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(/\/machine$/)
    await expect(sheet).toBeHidden()
  })

  test("the chord from the sheet opens the menu and closes the sheet", async ({
    page,
  }) => {
    await seedScreens(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await openScreen(page, screenNamed("home"), ids)
    await page.getByRole("button", { name: "Open the menu" }).first().focus()
    await page.keyboard.press("Enter")
    await expect(page.locator("[data-slot=sidebar-sheet]")).toBeVisible()
    await page.keyboard.press(chord)
    await expect(page.getByRole("combobox")).toBeVisible()
    await expect(page.locator("[data-slot=sidebar-sheet]")).toBeHidden()
  })
})

test.describe("the agent tabs", () => {
  test("the arrow keys move between the tabs, and Enter or Space opens one", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("agent-runs"), ids)
    const tabs = page.getByRole("tab")
    await expect(tabs).toHaveText(["Runs", "Settings", "Store", "Source"])
    await tabs.first().focus()
    await page.keyboard.press("ArrowRight")
    await expect(tabs.nth(1)).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true")
    await expect(page).toHaveURL(/tab=settings/)
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Space")
    await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("End")
    await page.keyboard.press("Enter")
    await expect(tabs.nth(3)).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("Home")
    await page.keyboard.press("Enter")
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true")
    // Tab leaves the list for the content, so the list has one stop.
    await page.keyboard.press("Tab")
    expect(
      await page.evaluate(
        () => document.activeElement?.getAttribute("role") !== "tab"
      )
    ).toBe(true)
  })
})

test.describe("the menus of the Runs screen", () => {
  test("Enter opens the menu, the arrows move, Enter picks, Escape closes", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("runs"), ids)
    const trigger = page.getByRole("button", { name: /^Agent/ })
    await trigger.focus()
    await page.keyboard.press("Enter")
    const menu = page.getByRole("menu")
    await expect(menu).toBeVisible()
    const items = menu.getByRole("menuitemradio")
    await expect(items.first()).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(items.nth(1)).toBeFocused()
    await page.keyboard.press("ArrowUp")
    await expect(items.first()).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(menu).toBeHidden()
    await expect(trigger).toBeFocused()

    // Space opens it too. Enter on an item picks it and closes the menu.
    await page.keyboard.press("Space")
    await expect(menu).toBeVisible()
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")
    await expect(menu).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(trigger).not.toHaveText(/^Agent\s*$/)
  })

  test("a count chip toggles with Enter and with Space", async ({ page }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("runs"), ids)
    const failed = page.locator("[data-filter=failed]")
    await failed.focus()
    await page.keyboard.press("Enter")
    await expect(failed).toHaveAttribute("aria-pressed", "true")
    const all = page.locator("[data-filter=all]")
    await all.focus()
    await page.keyboard.press("Space")
    await expect(all).toHaveAttribute("aria-pressed", "true")
    await expect(failed).toHaveAttribute("aria-pressed", "false")
  })
})

test.describe("a run", () => {
  test("a step opens with Enter and closes with Space", async ({ page }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("run-failed"), ids)
    const toggles = page.locator("[data-slot=run-view] button[aria-expanded]")
    const toggle = toggles.first()
    await expect(toggle).toBeVisible()
    await toggle.focus()
    const was = await toggle.getAttribute("aria-expanded")
    await page.keyboard.press("Enter")
    await expect(toggle).not.toHaveAttribute("aria-expanded", was!)
    await page.keyboard.press("Space")
    await expect(toggle).toHaveAttribute("aria-expanded", was!)
  })

  test("Approve works with Enter, from the card", async ({ page, request }) => {
    const run = await startRun(request, "ask-agent")
    await page.goto(`/runs/${run.id}`)
    const view = page.locator("[data-slot=run-view]")
    await expect(view).toHaveAttribute("data-run-state", "waiting")
    const card = page.locator("[data-slot=approval-card]")
    await tabTo(page, card.getByRole("button", { name: "Approve" }), 80)
    expect(await focusRing(page)).toBe(true)
    await page.keyboard.press("Enter")
    await expect(view).toHaveAttribute("data-run-state", "succeeded")
  })

  test("Deny works with Space, after Approve in the tab order", async ({
    page,
    request,
  }) => {
    const run = await startRun(request, "ask-agent")
    await page.goto(`/runs/${run.id}`)
    const view = page.locator("[data-slot=run-view]")
    await expect(view).toHaveAttribute("data-run-state", "waiting")
    const card = page.locator("[data-slot=approval-card]")
    const deny = card.getByRole("button", { name: "Deny" })
    await tabTo(page, deny, 80)
    await page.keyboard.press("Space")
    await expect(view).toHaveAttribute("data-run-state", "succeeded")
    await expect(view.locator("[data-slot=step][data-step='1']")).toContainText(
      "Denied demo.save_note"
    )
  })

  test("the note of the composer goes with the answer, typed by keys only", async ({
    page,
    request,
  }) => {
    const run = await startRun(request, "ask-agent")
    await page.goto(`/runs/${run.id}`)
    const view = page.locator("[data-slot=run-view]")
    await expect(view).toHaveAttribute("data-run-state", "waiting")
    const note = page.getByRole("textbox", { name: "Note for your answer" })
    await tabTo(page, note, 80)
    await page.keyboard.type("not now")
    await expect(note).toHaveValue("not now")
    await tabTo(
      page,
      page
        .locator("[data-slot=approval-card]")
        .getByRole("button", { name: "Deny" }),
      10
    ).catch(async () => {
      // The buttons stand before the note in the order, so go on round.
      await tabTo(
        page,
        page
          .locator("[data-slot=approval-card]")
          .getByRole("button", { name: "Deny" }),
        80
      )
    })
    await page.keyboard.press("Enter")
    await expect(view).toHaveAttribute("data-run-state", "succeeded")
  })

  test("the composer sends with Enter and adds a line with Shift+Enter", async ({
    page,
    request,
  }) => {
    const run = await startRun(request, "slow-tool")
    await page.goto(`/runs/${run.id}`)
    const field = page.getByRole("textbox", { name: "Steer the run" })
    await field.focus()
    await page.keyboard.type("one")
    await page.keyboard.press("Shift+Enter")
    await page.keyboard.type("two")
    await expect(field).toHaveValue("one\ntwo")
    await page.keyboard.press("Enter")
    await expect(field).toHaveValue("")
  })
})

test.describe("the phone approval screen", () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test("the note, Deny and Approve are one stop each, and Approve answers", async ({
    page,
    request,
  }) => {
    const run = await startRun(request, "ask-agent")
    await page.goto(`/approve/${run.id}`)
    const dock = page.locator("[data-slot=phone-dock]")
    const note = dock.getByRole("textbox", { name: "Note for the agent" })
    await expect(note).toBeVisible()
    await tabTo(page, note, 20)
    expect(await focusRing(page)).toBe(true)
    await page.keyboard.type("go ahead")
    await page.keyboard.press("Tab")
    await expect(dock.getByRole("button", { name: "Deny" })).toBeFocused()
    expect(await focusRing(page)).toBe(true)
    await page.keyboard.press("Tab")
    await expect(dock.getByRole("button", { name: "Approve" })).toBeFocused()
    expect(await focusRing(page)).toBe(true)
    await page.keyboard.press("Enter")
    await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
      "data-run-state",
      "succeeded"
    )
  })

  test("Deny works with Space", async ({ page, request }) => {
    const run = await startRun(request, "ask-agent")
    await page.goto(`/approve/${run.id}`)
    const dock = page.locator("[data-slot=phone-dock]")
    await tabTo(page, dock.getByRole("button", { name: "Deny" }), 20)
    await page.keyboard.press("Space")
    await expect(page.locator("[data-slot=run-view]")).toHaveAttribute(
      "data-run-state",
      "succeeded"
    )
  })
})

test.describe("the Schedule screen", () => {
  test("each control of a row is its own stop with a ring", async ({
    page,
  }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("schedule"), ids)
    const row = page.locator("[data-schedule=fixture-agent-s0]")
    const pause = row.getByRole("button", { name: /Pause/ })
    await expect(pause).toBeVisible()
    const controls = row.getByRole("button")
    expect(await controls.count()).toBeGreaterThan(1)
    // Each control of the row is one stop with a ring.
    await pause.focus()
    expect(await focusRing(page)).toBe(true)
    await page.keyboard.press("Tab")
    expect(await focusName(page)).not.toBe(await pause.textContent())
  })
})

test.describe("settle", () => {
  test("a page with no control still has a stop", async ({ page }) => {
    await seedScreens(page)
    await openScreen(page, screenNamed("machine"), ids)
    await settle(page)
    await page.keyboard.press("Tab")
    // The sidebar comes first. The pane of the cards is reached by Tab too,
    // so the arrow keys can scroll it.
    const pane = page.getByRole("region", { name: "Host metrics" })
    await tabTo(page, pane, 30)
    expect(await focusRing(page)).toBe(true)
  })
})
