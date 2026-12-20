// The navigation lock and the one check for links that leave the app
// (desktop shell spec, section 5.3). Only an `https:` or a `mailto:` link
// opens in the browser. A link of any other scheme, such as `file:`, `smb:`
// or the scheme of another app, can mount a share or start another app, so
// it opens nothing and the main process logs it.

import { shell, type WebContents } from "electron"

import { isAppUrl, isRunnerUrl } from "./scheme"

const OPENS = new Set(["https:", "mailto:"])

/** The scheme of a link, or null when it does not parse. */
function schemeOf(raw: string): string | null {
  try {
    return new URL(raw).protocol
  } catch {
    return null
  }
}

/** The scheme and the host of a link that parses, for the log. */
function originOf(raw: string): string {
  const url = new URL(raw)
  return url.host === "" ? url.protocol : `${url.protocol}//${url.host}`
}

/** True when a link of this scheme may open in the browser. */
export function opensOutside(raw: string): boolean {
  const scheme = schemeOf(raw)
  return scheme !== null && OPENS.has(scheme)
}

/**
 * Hands a link to the browser, or refuses it. True when it went to the
 * browser. `openExternal` of the preload, a navigation and a new window all
 * come here.
 */
export async function openOutside(raw: unknown): Promise<boolean> {
  if (typeof raw !== "string" || !opensOutside(raw)) {
    const scheme = typeof raw === "string" ? schemeOf(raw) : null
    console.warn(`[links] refused a link with the scheme ${scheme ?? "(none)"}`)
    return false
  }
  // The scheme and the host only: the path and the query of a link can hold
  // a token.
  console.log(`[links] sent a link to the browser: ${originOf(raw)}`)
  try {
    await shell.openExternal(raw)
    return true
  } catch (error) {
    console.warn(`[links] the browser did not open the link: ${String(error)}`)
    return false
  }
}

/** Locks the window to the app origin. */
export function lockNavigation(contents: WebContents): void {
  // No runner answer loads as a page, in the main frame or in a frame: a
  // link in the text of an agent can point at a runner path, and such a
  // page would pass the origin check. This event comes before will-navigate,
  // so a refusal here ends the navigation.
  contents.on("will-frame-navigate", (event) => {
    if (!isRunnerUrl(event.url)) return
    event.preventDefault()
    const where = event.isMainFrame ? "the window" : "a frame"
    console.warn(`[links] refused a navigation of ${where} to a runner path`)
  })
  // The main frame leaves the app origin: the link goes to the check.
  contents.on("will-navigate", (event) => {
    if (isAppUrl(event.url)) return
    event.preventDefault()
    void openOutside(event.url)
  })
  // No new window. A link that asks for one goes to the check.
  contents.setWindowOpenHandler(({ url }) => {
    void openOutside(url)
    return { action: "deny" }
  })
}
