// Links into the app (desktop shell spec 5.19, issue 13). A link such as
// `<scheme>://threads/<thread id>` opens the window on that thread. The
// scheme is LINK_SCHEME of desktop/identity.ts, in the `Info.plist` of the
// package (desktop/scripts/package.ts), so macOS hands a link to the app
// only in a package. A dev build gets a link only while it runs.
//
// A link only opens a place. Three forms open one, and the query and the
// hash of a link are never read, so a link cannot fill the composer or send
// a command: a link that did more gave GitHub Desktop a remote code
// execution bug in 2017. Any other link shows the window and does nothing.

import { app } from "electron"

import { LINK_SCHEME } from "../identity"
import { go, threadId, threadPath } from "./alerts"
import { type Feature, type ShellContext } from "./feature"

const THREAD = /^\/([^/]+)\/?$/

/**
 * The path of the web UI that a link opens, or null for a link that opens
 * no place. `threads/new` opens the new thread, which is the route `/`.
 */
export function pathOfLink(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== `${LINK_SCHEME}:`) return null
  if (url.username !== "" || url.password !== "" || url.port !== "") {
    return null
  }
  if (url.host === "settings") {
    return url.pathname === "" || url.pathname === "/" ? "/settings" : null
  }
  if (url.host !== "threads") return null
  const id = THREAD.exec(url.pathname)?.[1]
  if (id === undefined) return null
  if (id === "new") return "/"
  const thread = threadId(id)
  return thread === null ? null : threadPath(thread)
}

/** The shell, once the page of the window has loaded. */
let shell: ShellContext | null = null
/** The feature context, from the start of the window. */
let context: ShellContext | null = null
/** The place of the last link that came before the page loaded. */
let pending: string | null = null

/** Opens the place of a link, or shows the window. */
export function openLink(raw: string): void {
  const path = pathOfLink(raw)
  // The scheme and the path of the place only: a query can hold anything.
  console.log(`[thread-links] a link opens ${path ?? "no place"}`)
  if (shell === null) {
    // The window loads this path first (firstPath), or gets it at load.
    // A window that does not exist yet shows itself when it has painted.
    if (path !== null) pending = path
    return
  }
  if (path !== null) {
    go(shell, path)
    return
  }
  const window = shell.window()
  if (window !== null && !shell.hidden) {
    window.show()
    window.focus()
  }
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

/** The page has loaded: a link from now on goes through `onGo`. */
export function linksReady(): void {
  if (context === null) return
  shell = context
  const path = pending
  pending = null
  if (path !== null) go(shell, path)
}

/**
 * Must run before the app is ready: macOS sends the link that starts the
 * app as an `open-url` event before `ready`.
 */
export function listenForLinks(options: { hidden: boolean }): void {
  app.on("open-url", (event, raw) => {
    event.preventDefault()
    openLink(raw)
  })
  // The package claims the scheme in its `Info.plist`, and this makes it
  // the default app of the scheme. A dev build or a hidden check would make
  // the Electron binary the default app of the Mac, and it would stay so.
  if (app.isPackaged && !options.hidden) {
    app.setAsDefaultProtocolClient(LINK_SCHEME)
  }
}

export const threadLinksFeature: Feature = {
  name: "thread-links",
  start(started) {
    // A new window has not loaded its page yet.
    context = started
    shell = null
  },
}
