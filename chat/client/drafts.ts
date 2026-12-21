// The draft of each thread (thread screens spec 5.12, decision 0013): the
// text in the composer of a thread stays when the owner goes back to the
// list and opens the thread again, and when the phone drops the page in the
// background. The store sits behind the storage port that the app gives:
// `localStorage` in the window, memory in tests.
import { z } from "zod"

import type { StoragePort } from "./threads"

/** The key of the drafts in the storage port. */
export const DRAFTS_KEY = "agents.thread.drafts.v1"

/** The store keeps the newest drafts only, so the store does not grow. */
const KEEP = 50

const draftsSchema = z.record(z.string(), z.string())

export type DraftStore = {
  /** The draft of a thread. Empty when it has none. */
  read(thread: string): string
  /** Keeps the draft of a thread. An empty text removes it. */
  write(thread: string, text: string): void
}

/**
 * The drafts in storage. Null when the port throws (a private window). A
 * value that does not parse counts as no drafts.
 */
function load(storage: StoragePort): Record<string, string> | null {
  let text: string | null
  try {
    text = storage.get(DRAFTS_KEY)
  } catch {
    return null
  }
  if (text === null) return {}
  try {
    const parsed = draftsSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

/**
 * The drafts in a storage port. Storage holds the truth, so a second window
 * sees each write, and a write changes the draft of its own thread only. A
 * port that throws (a private window, a full store) keeps the drafts that
 * it refused in the memory of this page.
 */
export function draftStore(storage: StoragePort): DraftStore {
  // The drafts that storage refused, by thread. A later write that storage
  // takes removes the thread from here.
  const unsaved = new Map<string, string>()
  return {
    read(thread) {
      const kept = unsaved.get(thread)
      if (kept !== undefined) return kept
      return load(storage)?.[thread] ?? ""
    },
    write(thread, text) {
      // The newest copy, so the drafts of another window stay as they are.
      // The newest write goes last, so the oldest drafts drop first.
      const stored = load(storage)
      if (stored !== null) {
        const kept = new Map(Object.entries(stored))
        kept.delete(thread)
        if (text !== "") kept.set(thread, text)
        try {
          storage.set(
            DRAFTS_KEY,
            JSON.stringify(Object.fromEntries([...kept].slice(-KEEP))),
          )
          unsaved.delete(thread)
          return
        } catch {
          // The store is full: the draft stays in memory below.
        }
      }
      unsaved.set(thread, text)
    },
  }
}
