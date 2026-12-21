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

function load(storage: StoragePort): Record<string, string> {
  try {
    const text = storage.get(DRAFTS_KEY)
    if (text === null) return {}
    const parsed = draftsSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

/**
 * The drafts in a storage port. A port that throws (a private window, a full
 * store) keeps the drafts of this page only.
 */
export function draftStore(storage: StoragePort): DraftStore {
  // The drafts of this page, in the order of their last write. A port that
  // refuses a write still gives them back.
  let drafts = load(storage)
  return {
    read: (thread) => drafts[thread] ?? "",
    write(thread, text) {
      // The drafts of another window count too. The newest write goes
      // last, so the oldest drafts drop first.
      const kept = new Map(Object.entries({ ...drafts, ...load(storage) }))
      kept.delete(thread)
      if (text !== "") kept.set(thread, text)
      drafts = Object.fromEntries([...kept].slice(-KEEP))
      try {
        storage.set(DRAFTS_KEY, JSON.stringify(drafts))
      } catch {
        // The draft stays in memory until the page closes.
      }
    },
  }
}
