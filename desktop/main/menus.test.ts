// The menus of the main process with a fake `electron`
// (desktop/test/electron-mock.ts): the tests read the templates that the
// shell builds. It runs on Linux in CI, where no Electron binary exists.

import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installElectron } from "../test/electron-mock"

const electron = installElectron()
const { start } = await import("./shell")

const dataDir = await mkdtemp(join(tmpdir(), "desktop-menus-"))
const fromApp = { senderFrame: { origin: "app://app", parent: null } }

type Item = {
  id?: string
  label?: string
  role?: string
  type?: string
  accelerator?: string
  registerAccelerator?: boolean
  submenu?: Item[]
}

beforeEach(async () => {
  electron.reset()
  await start({ webRoot: dataDir, preload: "/p.cjs", dataDir, hidden: true })
})

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

function call(name: string, value: unknown): unknown {
  return electron.handlers.get(`shell:${name}`)?.(fromApp, value)
}

/** The labels of the Dock menu, "---" for a separator. */
function dockLabels(): string[] {
  const template = (electron.dock.menu?.template ?? []) as Item[]
  return template.map(({ label, type }) =>
    type === "separator" ? "---" : (label ?? ""),
  )
}

/** Each item of a template, the submenus flat. */
function items(template: unknown[] | undefined): Item[] {
  return ((template as Item[] | undefined) ?? []).flatMap((item) => [
    item,
    ...items(item.submenu),
  ])
}

// A Dock menu that misses a waiting thread, or keeps one that no longer
// waits, sends the owner to the wrong place.
test("with 2 threads that need you, the Dock menu lists New thread and those 2 threads", () => {
  call("setNeedsYou", {
    count: 2,
    threads: [
      { id: "a", title: "Fix the login form" },
      { id: "b", title: "Bump the SDK" },
    ],
  })
  expect(dockLabels()).toEqual([
    "New thread",
    "---",
    "Fix the login form",
    "Bump the SDK",
  ])

  call("setNeedsYou", { count: 0, threads: [] })
  expect(dockLabels()).toEqual(["New thread"])
})

// The menu shows the key of the table, and the web UI does the key: a
// registered accelerator would do the action twice on Linux. The window is
// not trusted, so a key of another shape never reaches the menu.
test("a key of the window shows on its item, unregistered, and a bad key is dropped", () => {
  call("setMenuKeys", {
    "full-list": "CmdOrCtrl+Shift+L",
    "needs-you": "CmdOrCtrl+Alt+A",
    sidebar: "CmdOrCtrl+B; rm -rf",
    quit: "CmdOrCtrl+Q",
  })
  const all = items(electron.appMenu?.template)
  const byId = (id: string) => all.find((item) => item.id === id)
  expect(byId("full-list")).toMatchObject({
    label: "Full list",
    accelerator: "CmdOrCtrl+Shift+L",
    registerAccelerator: false,
  })
  expect(byId("needs-you")?.accelerator).toBe("CmdOrCtrl+Alt+A")
  expect(byId("sidebar")?.accelerator).toBeUndefined()
  expect(all.some((item) => item.id === "quit")).toBe(false)
})
