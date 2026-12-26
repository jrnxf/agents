// What the thread view knows, for the parts in its slots (the panel, and
// later parts): the log it follows and the source that serves it. A slot
// reads it here, so it opens no second stream of the thread.
import * as React from "react"

import type { ThreadLog, ThreadTurn } from "@jrnxf/tiller/chat/client"
import type { SourceInfo } from "@jrnxf/tiller/chat/protocol"

export type ThreadViewContext = {
  log: ThreadLog
  /** The source that serves the view, for "This Mac". */
  info: SourceInfo | null
  /** The time now on the clock of the runner, as the view ticks it. */
  now: number
  /** The turns of the view, for the steps that Spent counts. */
  turns: readonly ThreadTurn[]
  /**
   * Scrolls the conversation to its end, for a send from the panel. It
   * returns a call that puts the view back, for a send that failed.
   */
  toEnd: () => () => void
}

const Context = React.createContext<ThreadViewContext | null>(null)

export const ThreadViewProvider = Context.Provider

/**
 * Where the thread panel shows: beside the conversation, or in the more
 * sheet of the phone (spec 5.12).
 */
export const PanelPlaceContext = React.createContext<"side" | "sheet">("side")

/** The log of the thread view around the caller, or null outside one. */
export function useThreadView(): ThreadViewContext | null {
  return React.useContext(Context)
}

/**
 * Whether the panel of a thread shows. It keeps the pick of each thread in
 * the storage of the browser. Storage that fails (a private window) keeps
 * the pick for this page only.
 */
export function usePanelOpen(
  thread: string | undefined,
): [boolean, () => void] {
  const key = thread === undefined ? null : `agents.thread-panel.${thread}`
  const read = React.useCallback(() => {
    if (key === null) return true
    try {
      return localStorage.getItem(key) !== "closed"
    } catch {
      return true
    }
  }, [key])
  const [open, setOpen] = React.useState(read)
  // A new thread in the same view reads its own pick.
  const [shownKey, setShownKey] = React.useState(key)
  if (shownKey !== key) {
    setShownKey(key)
    setOpen(read())
  }
  const toggle = React.useCallback(() => {
    setOpen((was) => {
      const next = !was
      if (key !== null) {
        try {
          if (next) localStorage.removeItem(key)
          else localStorage.setItem(key, "closed")
        } catch {
          // The pick holds for this page only.
        }
      }
      return next
    })
  }, [key])
  return [open, toggle]
}
