import * as React from "react"

/**
 * Puts focus on the element that `find` gives when a read again gives the
 * list after a failure, while `on`. The error line keeps its Try again
 * control while the read runs, so focus stays on it. When the list comes,
 * the error line leaves, and focus that was on it falls to the body. Focus
 * that the owner moved elsewhere during the read stays there.
 */
export function useFocusAfterList(
  find: () => HTMLElement | null | undefined,
  failed: boolean,
  listed: boolean,
  on: boolean,
) {
  const findTarget = React.useEffectEvent(find)
  const wasFailed = React.useRef(false)
  React.useEffect(() => {
    if (failed) {
      wasFailed.current = true
      return
    }
    if (!wasFailed.current || !listed) return
    wasFailed.current = false
    const active = document.activeElement
    if (on && (active === null || active === document.body)) {
      findTarget()?.focus({ preventScroll: true })
    }
  }, [failed, listed, on])
}
