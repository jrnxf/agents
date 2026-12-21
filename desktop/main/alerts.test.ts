// The Dock badge with a fake `electron` (desktop/test/electron-mock.ts). It
// runs on Linux in CI, where no Electron binary and no Dock exist.

import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installElectron } from "../test/electron-mock"

const electron = installElectron()
const { start } = await import("./shell")

const dataDir = await mkdtemp(join(tmpdir(), "desktop-alerts-"))
const fromApp = { senderFrame: { origin: "app://app", parent: null } }

beforeEach(() => {
  electron.reset()
})

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

// A badge that keeps the last count tells the owner that a thread waits when
// none does, and they stop trusting it.
test("the badge reads the needs-you count and clears at 0", async () => {
  await start({ webRoot: dataDir, preload: "/p.cjs", dataDir, hidden: true })
  const setNeedsYou = electron.handlers.get("shell:setNeedsYou")
  const set = (value: unknown) => setNeedsYou?.(fromApp, value)

  set({ count: 2, threads: [{ id: "a", title: "Fix the login form" }] })
  expect(electron.dock.getBadge()).toBe("2")

  expect(() => set({ count: -1, threads: [] })).toThrow()
  expect(electron.dock.getBadge()).toBe("2")

  set({ count: 0, threads: [] })
  expect(electron.dock.getBadge()).toBe("")
})
