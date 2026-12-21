// "Show the app in" and the menu bar item with a fake `electron`
// (desktop/test/electron-mock.ts). It runs on Linux in CI, where no
// Electron binary exists. Electron has no getter of the activation policy,
// so the fake records each one.

import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installElectron } from "../test/electron-mock"

const electron = installElectron()
const desktop = join(import.meta.dir, "..")
// A shell that is not hidden on a Mac makes a `Tray` from desktop/assets.
electron.appPath = desktop
const { start } = await import("./shell")
const { MenuBar, macSystem, menuBarNow } = await import("./tray")

const dataDir = await mkdtemp(join(tmpdir(), "desktop-tray-"))
const fromApp = { senderFrame: { origin: "app://app", parent: null } }

type Item = { id?: string; label?: string; type?: string; click?: () => void }

const three = {
  count: 3,
  threads: [
    { id: "a", title: "Fix the login form" },
    { id: "b", title: "Bump the SDK" },
    { id: "c", title: "Write the notes" },
  ],
}

async function startShell(hidden: boolean): Promise<void> {
  electron.reset()
  await start({ webRoot: dataDir, preload: "/p.cjs", dataDir, hidden })
}

beforeEach(async () => {
  await rm(join(dataDir, "show-in.json"), { force: true })
  await startShell(true)
})

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

function call(name: string, value?: unknown): unknown {
  return electron.handlers.get(`shell:${name}`)?.(fromApp, value)
}

/** The items of the menu of the item, or [] with no item. */
function menuItems(): Item[] {
  const menu = menuBarNow()?.menu as unknown as { template: Item[] } | undefined
  return menu?.template ?? []
}

function labels(): string[] {
  return menuItems().map(({ label, type }) =>
    type === "separator" ? "---" : (label ?? ""),
  )
}

function click(id: string): void {
  menuItems()
    .find((item) => item.id === id)
    ?.click?.()
}

// A wrong policy leaves the app with no Dock icon and no menu bar item, so
// the owner cannot reach the window.
test("each value sets its policy and its item: Dock, Menu bar, Both", () => {
  electron.reset()
  const bar = new MenuBar(macSystem(desktop), {
    newThread: () => undefined,
    go: () => undefined,
    showWindow: () => undefined,
    quit: () => undefined,
  })
  const live = () => electron.trays.filter((tray) => !tray.destroyed).length
  const none = { count: 0, threads: [] }

  bar.apply("dock", none)
  expect({ policy: electron.policies.at(-1), trays: live() }).toEqual({
    policy: "regular",
    trays: 0,
  })
  bar.apply("menu-bar", none)
  expect({ policy: electron.policies.at(-1), trays: live() }).toEqual({
    policy: "accessory",
    trays: 1,
  })
  bar.apply("both", none)
  expect({ policy: electron.policies.at(-1), trays: live() }).toEqual({
    policy: "regular",
    trays: 1,
  })

  const [tray] = electron.trays
  // The template image of the bundle, at 1x and 2x, follows the menu bar.
  expect(tray?.image).toMatchObject({ scales: [1, 2], template: true })
  // A click opens the menu only: a show on `click` fires under the menu.
  expect(tray?.listeners.has("click")).toBe(false)

  bar.apply("dock", none)
  expect(live()).toBe(0)
})

// Issue 16, test 1: "the menu bar count differs from the Dock badge".
test("with 3 threads that need you, the title reads 3 as the Dock badge does, and the menu lists them", () => {
  expect(menuBarNow()).toBeNull()
  call("setShowIn", "both")
  call("setNeedsYou", three)
  expect(menuBarNow()?.item.getTitle()).toBe("3")
  expect(electron.dock.badge).toBe("3")
  expect(labels()).toEqual([
    "New thread",
    "---",
    "Fix the login form",
    "Bump the SDK",
    "Write the notes",
    "---",
    "Show the window",
    "Quit",
  ])

  call("setNeedsYou", { count: 0, threads: [] })
  expect(menuBarNow()?.item.getTitle()).toBe("")
  expect(labels()).toEqual(["New thread", "---", "Show the window", "Quit"])
})

// Issue 16, test 3: "the setting is lost at restart".
test("the value survives a restart, and a bad value is refused", async () => {
  expect(call("getShowIn")).toBe("dock")
  call("setShowIn", "menu-bar")
  expect(() => call("setShowIn", "tray")).toThrow()

  await startShell(true)
  expect(call("getShowIn")).toBe("menu-bar")
  expect(menuBarNow()).not.toBeNull()
})

// Issue 16, test 2: "Menu bar mode leaves no way to show the window".
test("with Menu bar, Show the window shows the closed window again", async () => {
  call("setShowIn", "menu-bar")
  await startShell(false)
  const [window] = electron.windows
  window?.emit("ready-to-show")
  expect(window?.visible).toBe(true)

  window?.emit("close", { preventDefault: () => undefined })
  expect(window?.visible).toBe(false)
  click("show-window")
  expect(window?.visible).toBe(true)
})
