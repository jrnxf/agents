import * as React from "react"

/**
 * The attribute of a Try again control of a list. The hook below moves
 * focus only when focus was on such a control.
 */
export const LIST_RETRY = "data-list-retry"

/** True when the node is a Try again control of a list. */
function isRetry(node: EventTarget | null): node is HTMLElement {
  return node instanceof HTMLElement && node.hasAttribute(LIST_RETRY)
}

/**
 * Puts focus on the element that `find` gives when a read again gives the
 * list after a failure, while `on`. The error line keeps its Try again
 * control while the read runs, so focus stays on it. When the list comes,
 * the error line leaves, and focus that was on it falls to the body.
 *
 * It moves focus only when focus was on a Try again: a background read
 * after a failure moves nothing, so the one-key shortcuts of the page still
 * work. Focus that the owner moved elsewhere during the read stays there.
 * `ready` is false while the place of the target still loads, and then the
 * hook waits for it.
 */
export function useFocusAfterList(
  find: () => HTMLElement | null | undefined,
  failed: boolean,
  ready: boolean,
  on: boolean,
) {
  const findTarget = React.useEffectEvent(find)
  // Focus was on a Try again, last.
  const armed = React.useRef(false)
  React.useEffect(() => {
    if (!failed) return
    armed.current = isRetry(document.activeElement)
    const enter = (event: FocusEvent) => {
      armed.current = isRetry(event.target)
    }
    // A Try again that leaves the page takes its focus with it, and that
    // keeps the hook armed. A Try again that the owner leaves for no other
    // control (a click on the page) disarms it.
    const leave = (event: FocusEvent) => {
      const target = event.target
      if (!isRetry(target) || event.relatedTarget !== null) return
      queueMicrotask(() => {
        if (target.isConnected) armed.current = false
      })
    }
    document.addEventListener("focusin", enter)
    document.addEventListener("focusout", leave)
    return () => {
      document.removeEventListener("focusin", enter)
      document.removeEventListener("focusout", leave)
    }
  }, [failed])
  React.useEffect(() => {
    if (failed || !ready || !armed.current) return
    armed.current = false
    const active = document.activeElement
    if (on && (active === null || active === document.body)) {
      findTarget()?.focus({ preventScroll: true })
    }
  }, [failed, ready, on])
}
