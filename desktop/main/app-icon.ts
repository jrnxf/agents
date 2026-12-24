// The app icon setting (desktop shell spec 5.25). `app.dock.setIcon`
// changes the icon of the running app only. The Dock of a closed app shows
// what the Dock tile plug-in draws (desktop/dock-tile), so the main process
// also writes the choice to the user defaults of the app, where the plug-in
// reads it, and posts a notification so that the plug-in draws it at once.
// Finder, Launchpad and Spotlight show the custom icon of the `.app`, which
// the main process sets as Get Info does. macOS 26 restyles the icon of the
// bundle in its Dark, Clear and Tinted icon styles, but not a custom icon.
// The choice lives in the
// localStorage of the window, as the theme does. So the main process keeps
// a copy in a file of its own, and sets the Dock again at each start, before
// the window shows.
//
// The tiles are PNGs at the largest Dock size, 256 pt at 2x
// (desktop/assets/dock, made from the SVG beside each one).

import { app, nativeImage, systemPreferences, type NativeImage } from "electron"
import { execFile } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { APP_ICONS, DEFAULT_APP_ICON, type AppIcon } from "../contract"
import { APP_ID } from "../identity"
import { type Feature, type ShellContext } from "./feature"
import { save } from "./save"

const FILE = "app-icon.json"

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

/** The key of the user defaults that the Dock tile plug-in reads. */
export const DOCK_TILE_KEY = "AppIcon"

/** The notification that tells the plug-in to draw the tile again. */
export const DOCK_TILE_NOTE = `${APP_ID}.app-icon`

/**
 * Hands the icon to the Dock tile plug-in, for the Dock of the closed app.
 * A failure leaves the plug-in on the last icon, or on the default.
 */
function tellDockTile(icon: AppIcon): void {
  // `app.dock` and these calls exist on macOS only.
  if (app.dock === undefined) return
  try {
    systemPreferences.setUserDefault(DOCK_TILE_KEY, "string", icon)
    systemPreferences.postNotification(DOCK_TILE_NOTE, {}, true)
  } catch (error) {
    console.warn(`[app-icon] could not tell the Dock tile: ${String(error)}`)
  }
}

/** Sets the Dock tile. `app.dock` exists on macOS only. */
function showIcon(icon: AppIcon): void {
  app.dock?.setIcon(imageOf(icon))
  current = icon
  tellDockTile(icon)
}

/** The `.app` of a packaged build, or null in a dev run. */
function appBundle(): string | null {
  if (!app.isPackaged || app.dock === undefined) return null
  // The executable is <name>.app/Contents/MacOS/<name>.
  const bundle = resolve(app.getPath("exe"), "..", "..", "..")
  return bundle.endsWith(".app") ? bundle : null
}

// Sets the custom icon of a file, as Get Info does. The paths come as
// arguments, never in the script text.
const SET_ICON = `ObjC.import("AppKit")
function run(argv) {
  const image = $.NSImage.alloc.initWithContentsOfFile(argv[0])
  return $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, argv[1], 0)
}`

/**
 * Sets the custom icon of the `.app`, for Finder, Launchpad and Spotlight.
 * Always an explicit icon, the default too: the Dock caches the icon of
 * the bundle, so a removed custom icon can stay on its tile. With
 * `onlyIfMissing`, it sets the icon only when the bundle has none, as after
 * an update, which replaces the bundle. A failure keeps the old icon.
 */
function stampBundle(icon: AppIcon, onlyIfMissing: boolean): void {
  const bundle = appBundle()
  if (bundle === null) return
  // The file that holds a custom icon of a folder.
  if (onlyIfMissing && existsSync(join(bundle, "Icon\r"))) return
  // osascript cannot read inside the asar archive, so it reads the tile of
  // the Dock tile plug-in, a plain file.
  const image = join(
    bundle,
    "Contents",
    "PlugIns",
    "DockTile.docktileplugin",
    "Contents",
    "Resources",
    `${icon}.png`,
  )
  execFile(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "-e", SET_ICON, image, bundle],
    (error, stdout) => {
      if (error !== null || stdout.trim() !== "true") {
        console.warn(
          `[app-icon] could not set the icon of the app: ${String(error ?? stdout)}`,
        )
      }
    },
  )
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

/**
 * The icon that the copy in the data folder holds: the one that the start
 * read, or the last write that went through. A failed write leaves it.
 */
let saved: AppIcon = DEFAULT_APP_ICON

// The writes go one after another through one chain, so two quick changes
// cannot land out of order. A crash mid-write leaves the old copy whole.
let writes: Promise<void> = Promise.resolve()

/**
 * Writes the icon to the copy, unless the copy holds it. The check runs in
 * the chain, after the writes before it: so a repeat call after a failed
 * write writes again, also when it came while that write was out, and a
 * call for the held icon after a call for another one still writes.
 */
function writeAppIcon(dataDir: string, icon: AppIcon): Promise<void> {
  const file = join(dataDir, FILE)
  const write = writes.then(async () => {
    if (icon === saved) return
    await save(file, JSON.stringify({ icon }))
    saved = icon
  })
  // A failed write must not stop the next one.
  writes = write.catch(() => undefined)
  return write
}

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
    else {
      showIcon(icon)
      stampBundle(icon, false)
    }
  }
  await writeAppIcon(context.dataDir, icon)
}

export const appIconFeature: Feature = {
  name: "app-icon",
  handlers: { setAppIcon },
  start(context) {
    current = readAppIcon(context.dataDir)
    saved = current
    if (context.hidden) return
    showAppIconAgain()
    stampBundle(current, true)
  },
}
