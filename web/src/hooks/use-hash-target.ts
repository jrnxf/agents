import { useEffect } from "react"

/** How long a link waits for its target to load. */
const WAIT_MS = 15_000

/** How long the mark stays on the target. */
const MARK_MS = 2_500

/**
 * Scrolls the element that the URL hash names into view and marks it briefly.
 * The page loads its lists after the first paint, so the browser cannot do
 * this alone on a cold load: this waits for the element to show.
 */
export function useHashTarget() {
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1))
    if (id === "") return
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
    }
  }, [])
}
