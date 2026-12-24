import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { installElectron } from "../test/electron-mock"
import { type ShellContext } from "./feature"

// app-icon.ts imports `electron`: the fake comes first.
const electron = installElectron()
// The Dock tiles live in desktop/assets/dock.
electron.appPath = join(import.meta.dir, "..")
const { appIconFeature, readAppIcon } = await import("./app-icon")

// Each test file shares one fake. The shell tests start each feature, so
// they leave a Dock icon set, and the first test here then sees it.
// A hidden start with no copy puts the icon of app-icon.ts back to the
// default, so no test sees the icon that another test or file left.
beforeEach(() => {
  electron.reset()
  appIconFeature.start?.({
    window: () => null,
    dataDir: join(tmpdir(), "app-icon-no-copy"),
    hidden: true,
  })
})

const folders: string[] = []
afterEach(() => {
  electron.reset()
  electron.appPath = join(import.meta.dir, "..")
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

// Not hidden: the hidden check leaves the Dock alone.
function context(): ShellContext {
  const dataDir = mkdtempSync(join(tmpdir(), "app-icon-"))
  folders.push(dataDir)
  return { window: () => null, dataDir, hidden: false }
}

async function setAppIcon(shell: ShellContext, icon: unknown): Promise<void> {
  const handler = appIconFeature.handlers?.setAppIcon
  if (handler === undefined) throw new Error("No setAppIcon handler.")
  await handler(shell, icon)
}

function tile(icon: string): Buffer {
  return readFileSync(
    join(import.meta.dir, "..", "assets", "dock", `${icon}.png`),
  )
}

// The bug: the window is not trusted, and the name picks a file. A value
// that is not one of the three icons must not reach the Dock or the copy
// that the next start reads.
test("an icon that is not in the list changes neither the Dock nor the copy", async () => {
  const shell = context()
  for (const icon of ["../../tray", "Dark-on-green", "", 1, null, {}]) {
    await setAppIcon(shell, icon)
  }
  expect(electron.dock.icon).toBeNull()
  expect(electron.userDefaults.size).toBe(0)
  expect(readAppIcon(shell.dataDir)).toBe("dark-on-green")
})

// The bug: macOS puts the icon of the bundle back at each start, so the
// owner's pick is gone after a restart. The Dock tile plug-in, which draws
// the tile of the closed app, reads the pick from the user defaults.
test("the saved icon goes on the Dock again at the next start", async () => {
  const shell = context()
  await setAppIcon(shell, "white-on-dark")
  // Another data folder moves the Dock on, so only the copy holds the pick.
  await setAppIcon(context(), "green-on-dark")
  electron.reset()
  appIconFeature.start?.(shell)
  expect(electron.dock.icon?.buffer).toEqual(tile("white-on-dark"))
  expect(electron.userDefaults.get("AppIcon")).toBe("white-on-dark")
})

// The bug: the window sends its icon again while the first write is still
// out. The second call skipped its write and said it went through, so the
// owner's pick was lost after a restart when the first write failed.
test("a second call for the icon while its write fails also fails", async () => {
  const shell = context()
  // A file in place of the data folder: each write fails.
  const blocked = { ...shell, dataDir: join(shell.dataDir, "file") }
  await Bun.write(blocked.dataDir, "")
  const first = setAppIcon(blocked, "white-on-dark")
  const second = setAppIcon(blocked, "white-on-dark")
  expect(
    await first.then(
      () => "ok",
      () => "failed",
    ),
  ).toBe("failed")
  expect(
    await second.then(
      () => "ok",
      () => "failed",
    ),
  ).toBe("failed")
})
