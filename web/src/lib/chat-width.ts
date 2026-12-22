import * as React from "react"

/**
 * How wide the messages and the composer of a thread can grow, as in T3 Code:
 * comfortable (max-w-3xl), wide (max-w-6xl) or full. index.css sets
 * --chat-width from the data-chat-width mark on the root.
 */
export type ChatWidth = "comfortable" | "wide" | "full"

const storageKey = "chat-width"

function read(): ChatWidth {
  try {
    const held = localStorage.getItem(storageKey)
    if (held === "wide" || held === "full") return held
  } catch {
    // A blocked storage leaves the default width.
  }
  return "comfortable"
}

let current: ChatWidth = typeof window === "undefined" ? "comfortable" : read()
const listeners = new Set<() => void>()

function apply() {
  const root = document.documentElement
  if (current === "comfortable") delete root.dataset.chatWidth
  else root.dataset.chatWidth = current
}

if (typeof window !== "undefined") {
  apply()
  // A change in another tab comes here too.
  window.addEventListener("storage", (event) => {
    if (event.key !== storageKey) return
    current = read()
    apply()
    for (const listener of listeners) listener()
  })
}

export function setChatWidth(next: ChatWidth) {
  current = next
  try {
    if (next === "comfortable") localStorage.removeItem(storageKey)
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

/** The chat width choice of this device. */
export function useChatWidth(): ChatWidth {
  return React.useSyncExternalStore(
    subscribe,
    () => current,
    () => "comfortable",
  )
}
