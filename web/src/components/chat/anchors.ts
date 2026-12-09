import * as React from "react"

/** Receives the buttons of one transcript item, or null when they are gone. */
export type AnchorRef = (el: HTMLElement | null) => void

/**
 * Receives the buttons of each item that has some, by a key of its own. A
 * host uses it to show a bar that stands in for buttons out of view.
 */
export type RegisterAnchor = (key: string, el: HTMLElement | null) => void

/** The ref of the buttons of one item. It stays the same between renders. */
export function useAnchorRef(
  register: RegisterAnchor | undefined,
  key: string,
): AnchorRef {
  return React.useCallback(
    (el: HTMLElement | null) => register?.(key, el),
    [register, key],
  )
}
