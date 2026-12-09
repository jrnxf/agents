import { useEffect } from "react"

/** How long a link waits for its target to load. */
const WAIT_MS = 15_000

/** How long the mark stays on the target. */
const MARK_MS = 2_500

function hashId() {
  try {
    return decodeURIComponent(window.location.hash.slice(1))
  } catch {
    // A pasted link with a stray "%" must not break Home.
    return ""
  }
}

/** Waits for the element, reveals it, and returns a function that undoes it. */
function seek(id: string) {
  if (id === "") return undefined
  let marked: HTMLElement | undefined
  let markTimer: ReturnType<typeof setTimeout> | undefined
  const observer = new MutationObserver(() => {
    if (reveal()) observer.disconnect()
  })
  const giveUp = setTimeout(() => {
    observer.disconnect()
  }, WAIT_MS)
  function reveal() {
    const el = document.getElementById(id)
    if (!el) return false
    el.scrollIntoView({ block: "center" })
    el.setAttribute("data-hash-target", "")
    marked = el
    markTimer = setTimeout(() => {
      el.removeAttribute("data-hash-target")
    }, MARK_MS)
    clearTimeout(giveUp)
    return true
  }
  if (!reveal()) {
    observer.observe(document.body, { childList: true, subtree: true })
  }
  return () => {
    observer.disconnect()
    clearTimeout(giveUp)
    clearTimeout(markTimer)
    marked?.removeAttribute("data-hash-target")
  }
}

/**
 * Scrolls the element that the URL hash names into view and marks it briefly.
 * The page loads its lists after the first paint, so the browser cannot do
 * this alone on a cold load: this waits for the element to show. It runs again
 * when the hash changes, as when a push opens the window that is already open.
 */
export function useHashTarget() {
  useEffect(() => {
    let stop: (() => void) | undefined
    function start() {
      stop?.()
      stop = seek(hashId())
    }
    start()
    window.addEventListener("hashchange", start)
    return () => {
      window.removeEventListener("hashchange", start)
      stop?.()
    }
  }, [])
}
