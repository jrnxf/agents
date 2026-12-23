// The layout of the diffs: unified, or split into the old and the new file.
// One choice holds for every diff of the app, and the browser keeps it, as
// GitHub keeps the diff view of a user. A phone always shows unified.
import * as React from "react"

import { recall, remember } from "@/lib/remember"

export type DiffLayout = "unified" | "split"

const KEY = "diff-layout"

let layout: DiffLayout =
  recall<DiffLayout>(KEY) === "split" ? "split" : "unified"
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setDiffLayout(next: DiffLayout): void {
  if (next === layout) return
  layout = next
  remember(KEY, next)
  for (const listener of listeners) listener()
}

/** The layout of the diffs, and the setter that changes it for each diff. */
export function useDiffLayout(): [DiffLayout, (next: DiffLayout) => void] {
  const value = React.useSyncExternalStore(
    subscribe,
    () => layout,
    () => "unified" as const,
  )
  return [value, setDiffLayout]
}
