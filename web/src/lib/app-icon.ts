import * as React from "react"

import { APP_ICONS, type AppIcon } from "../../../desktop/contract"
import { shell } from "./shell"

export type { AppIcon }

// public/theme.js reads the same key and sets the favicon before the first
// paint, so a saved choice never flashes the default icon.
const storageKey = "app-icon"
const DEFAULT: AppIcon = "dark-on-green"

/** The favicon of each icon. public/theme.js holds the same paths. */
const FAVICON: Record<AppIcon, string> = {
  "dark-on-green": "/favicon.svg",
  "green-on-dark": "/favicon-green-on-dark.svg",
  "white-on-dark": "/favicon-white-on-dark.svg",
}

function read(): AppIcon {
  try {
    const held = localStorage.getItem(storageKey)
    const icon = APP_ICONS.find((name) => name === held)
    if (icon) return icon
  } catch {
    // A blocked storage leaves the default icon.
  }
  return DEFAULT
}

let current: AppIcon = typeof window === "undefined" ? DEFAULT : read()
const listeners = new Set<() => void>()

/**
 * Points the favicon at the icon. The manifest and the Home Screen icon stay:
 * a Home Screen app keeps the icon it had when it was added (WebKit bug
 * 216197).
 */
function apply() {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (link && link.getAttribute("href") !== FAVICON[current]) {
    link.href = FAVICON[current]
  }
}

/** Sends the choice to the desktop shell, which sets the Dock tile. */
function tellShell() {
  shell?.setAppIcon(current).catch(() => undefined)
}

if (typeof window !== "undefined") {
  apply()
  tellShell()
  // A change in another tab comes here too.
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey) return
    current = read()
    apply()
    tellShell()
    for (const listener of listeners) listener()
  })
}

export function setAppIcon(next: AppIcon) {
  current = next
  try {
    if (next === DEFAULT) localStorage.removeItem(storageKey)
    else localStorage.setItem(storageKey, next)
  } catch {
    // The choice still holds for this page.
  }
  apply()
  tellShell()
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The app icon choice of this device. */
export function useAppIcon(): AppIcon {
  return React.useSyncExternalStore(
    subscribe,
    () => current,
    () => DEFAULT,
  )
}
