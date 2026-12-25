import * as React from "react"

import { remember } from "@/lib/remember"

/** The box of a composer at rest, as the browser keeps it. */
export type SavedBox = { width: number; height: number }

/**
 * Remembers the box of a composer under `key` while it is at rest: the
 * shape that the next visit opens with, before the owner types, adds a file
 * or picks by hand. Its width is the client width, which the skeleton reads
 * back.
 *
 * A layout effect: its cleanup runs in the commit that ends the rest, before
 * the next resize callback, so a box with an error line is never saved.
 */
export function useSavedBox(
  key: string,
  find: () => HTMLElement | null | undefined,
  resting: boolean,
) {
  const findRoot = React.useEffectEvent(find)
  React.useLayoutEffect(() => {
    const root = findRoot()
    if (!resting || !root) return
    // A hidden composer has no width, and its box must not replace the last
    // good one.
    const observer = new ResizeObserver(() => {
      if (root.clientWidth === 0) return
      remember(key, {
        width: root.clientWidth,
        height: root.offsetHeight,
      } satisfies SavedBox)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [key, resting])
}
