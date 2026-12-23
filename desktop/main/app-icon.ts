// The app icon setting (desktop shell spec 5.25). The Dock shows the chosen
// icon while the app runs: `app.dock.setIcon` changes the icon of the
// running app only, so Finder, Launchpad and the Dock of a closed app keep
// the icon of the bundle. The choice lives in the localStorage of the
// window, as the theme does. So the main process keeps a copy in a file of
// its own, and sets the Dock again at each start, before the window shows.
//
// The tiles are PNGs at the largest Dock size, 256 pt at 2x
// (desktop/assets/dock, made from the SVG beside each one).

import { app, nativeImage, type NativeImage } from "electron"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { APP_ICONS, type AppIcon } from "../contract"
import { type Feature, type ShellContext } from "./feature"
import { save } from "./save"

const FILE = "app-icon.json"

const DEFAULT_APP_ICON: AppIcon = "dark-on-green"

function isAppIcon(value: unknown): value is AppIcon {
  return APP_ICONS.some((icon) => icon === value)
}

/** The copy in the data folder, or the default when there is none. */
export function readAppIcon(dataDir: string): AppIcon {
  try {
    const held = (
      JSON.parse(readFileSync(join(dataDir, FILE), "utf8")) as {
        icon?: unknown
      }
    ).icon
    return isAppIcon(held) ? held : DEFAULT_APP_ICON
  } catch {
    return DEFAULT_APP_ICON
  }
}

function imageOf(icon: AppIcon): NativeImage {
  // Read through `fs`, which reads inside the asar archive of the package.
  const file = join(app.getAppPath(), "assets", "dock", `${icon}.png`)
  return nativeImage.createFromBuffer(readFileSync(file), { scaleFactor: 2 })
}

/** The icon that the Dock shows now. */
let current: AppIcon = DEFAULT_APP_ICON

/** Sets the Dock tile. `app.dock` exists on macOS only. */
function showIcon(icon: AppIcon): void {
  app.dock?.setIcon(imageOf(icon))
  current = icon
}

/**
 * Sets the Dock tile again. A new Dock tile, after the app leaves the menu
 * bar, starts with the icon of the bundle (tray.ts).
 */
export function showAppIconAgain(): void {
  try {
    showIcon(current)
  } catch (error) {
    console.warn(`[app-icon] could not set the Dock icon: ${String(error)}`)
  }
}

// The writes go one after another through one chain, so two quick changes
// cannot land out of order. A crash mid-write leaves the old copy whole.
let writes: Promise<void> = Promise.resolve()

function writeAppIcon(dataDir: string, icon: AppIcon): Promise<void> {
  const file = join(dataDir, FILE)
  const write = writes.then(() => save(file, JSON.stringify({ icon })))
  // A failed write must not stop the next one.
  writes = write.catch(() => undefined)
  return write
}

/**
 * The icon of the copy in the data folder, as the last write asked for it.
 * Null after a failed write, so the next call writes again.
 */
let saved: AppIcon | null = DEFAULT_APP_ICON

async function setAppIcon(context: ShellContext, icon: unknown): Promise<void> {
  // The value comes from the window: only a name of the list may pick a
  // file. Anything else changes nothing.
  if (!isAppIcon(icon)) {
    console.warn("[app-icon] ignored an icon that is not in the list.")
    return
  }
  // The window sends its icon at each load, so most calls change nothing.
  if (icon !== current) {
    // The hidden check must not change the Dock of the Mac it runs on.
    if (context.hidden) current = icon
    else showIcon(icon)
  }
  if (icon === saved) return
  saved = icon
  try {
    await writeAppIcon(context.dataDir, icon)
  } catch (error) {
    if (saved === icon) saved = null
    throw error
  }
}

export const appIconFeature: Feature = {
  name: "app-icon",
  handlers: { setAppIcon },
  start(context) {
    current = readAppIcon(context.dataDir)
    saved = current
    if (!context.hidden) showAppIconAgain()
  },
}
