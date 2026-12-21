// Opens a path in the window through `onGo`: a clicked alert (desktop shell
// spec 5.18) or a link into the app (spec 5.19). The page subscribes to
// `onGo` only after its script runs, and the preload drops a message that
// no listener takes. So a path waits here until the page pulls it: the
// preload sends GO_READY as the page subscribes. A load of a new page (a
// reload) makes a path wait again.

import { app, type BrowserWindow } from "electron"

import { GO_READY, channelOf } from "../contract"
import { type Feature, type ShellContext } from "./feature"
import { fromApp } from "./ipc"

/** The feature context, from the start of the window. */
let context: ShellContext | null = null
/** The page of the window listens to `onGo`. */
let loaded = false
/** The last path that came before the page listened. */
let pending: string | null = null

/** Brings the window to the front. An `accessory` app (menu bar only) does
 * not come to the front by a window show, so macOS takes the focus too. */
function front(window: BrowserWindow): void {
  window.show()
  window.focus()
  if (process.platform === "darwin") app.focus({ steal: true })
}

function send(started: ShellContext, path: string): void {
  const window = started.window()
  if (window === null) return
  if (!started.hidden) front(window)
  window.webContents.send(channelOf("onGo"), path)
}

/** Opens a path in the window, now or when the page listens. */
export function go(path: string): void {
  if (context === null || !loaded) {
    pending = path
    return
  }
  send(context, path)
}

/** Shows the window, unless in the test mode. */
export function showWindow(): void {
  const window = context?.window() ?? null
  if (window !== null && context?.hidden === false) front(window)
}

/**
 * The path that the window loads first: the place of a link that started
 * the app, or `/`. The shell reads it once, as it loads the page.
 */
export function firstPath(): string {
  const path = pending ?? "/"
  pending = null
  return path
}

export const goFeature: Feature = {
  name: "go",
  start(started) {
    context = started
    loaded = false
    const contents = started.window()?.webContents
    if (contents === undefined) return
    // A new page has not subscribed yet. A move inside the page (the router
    // of the web UI) keeps the page and its listener.
    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) loaded = false
    })
    contents.ipc.on(GO_READY, (event) => {
      if (!fromApp(event)) return
      loaded = true
      const path = pending
      pending = null
      if (path !== null) send(started, path)
    })
  },
}
