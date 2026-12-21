import * as React from "react"

/** True while the media query matches. False on the server. */
export function useMediaQuery(query: string): boolean {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query)
      list.addEventListener("change", onChange)
      return () => list.removeEventListener("change", onChange)
    },
    [query],
  )
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  )
}

/** The `md` breakpoint of Tailwind: the sidebar shows, not the sheet. */
export const WIDE_QUERY = "(min-width: 48rem)"

/** True below the `md` breakpoint of Tailwind (48rem). */
export function useIsPhone(): boolean {
  return useMediaQuery("(max-width: 47.99rem)")
}
