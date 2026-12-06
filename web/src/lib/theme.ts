import * as React from "react"

export type Theme = "system" | "light" | "dark"

// public/theme.js reads the same key before the first paint.
const storageKey = "theme"
const darkQuery = "(prefers-color-scheme: dark)"
// The colours of the browser bar. They match --background in index.css.
const barColor = { light: "#ffffff", dark: "#0a0a0a" }

function read(): Theme {
  try {
    const held = localStorage.getItem(storageKey)
    if (held === "light" || held === "dark") return held
  } catch {
    // A blocked storage leaves the system theme.
  }
  return "system"
}

let current: Theme = typeof window === "undefined" ? "system" : read()
const listeners = new Set<() => void>()

/** Puts the class and the bar colour on the page. */
function apply() {
  const dark =
    current === "dark" ||
    (current === "system" && window.matchMedia(darkQuery).matches)
  const root = document.documentElement
  root.classList.toggle("dark", dark)
  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"]',
  )) {
    meta.content = dark ? barColor.dark : barColor.light
  }
}

if (typeof window !== "undefined") {
  apply()
  // The system theme can change while the page is open.
  window.matchMedia(darkQuery).addEventListener("change", () => {
    if (current === "system") apply()
  })
  // A change in another tab comes here too.
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey) return
    current = read()
    apply()
    for (const listener of listeners) listener()
  })
}

export function setTheme(next: Theme) {
  current = next
  try {
    if (next === "system") localStorage.removeItem(storageKey)
    else localStorage.setItem(storageKey, next)
  } catch {
    // The choice still holds for this page.
  }
  apply()
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The theme choice of the owner: system, light or dark. */
export function useTheme(): Theme {
  return React.useSyncExternalStore(
    subscribe,
    () => current,
    () => "system",
  )
}
