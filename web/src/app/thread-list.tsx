import * as React from "react"

import { appThreadList } from "@/api/thread-sources"

// The thread list of the page (desktop shell spec 5.22) for React: the one
// list of the window, `appThreadList()` of `@/api/thread-sources`, which
// also picks its sources. The thin sidebar reads it here, the alerts of the
// shell read the same list, and the full list, the filter and the palette
// read it later.
import type {
  OpenCard,
  ThreadList,
  ThreadListSnapshot,
} from "@jrnxf/agents/chat/client"

const ThreadListContext = React.createContext<{
  list: ThreadList
  /** Reads the host threads again, once at a time. */
  refreshHost: () => void
  /** Sets the open card of a thread that the page follows, or null. */
  reportOpenCard: (thread: string, card: OpenCard | null) => void
} | null>(null)

/** Runs `run` once at a time. A call while it runs runs it once more after. */
function coalesce(run: () => Promise<void>): () => void {
  let running = false
  let again = false
  const go = () => {
    if (running) {
      again = true
      return
    }
    running = true
    run()
      .catch(() => {
        // The store keeps the last list. The next change reads it again.
      })
      .finally(() => {
        running = false
        if (again) {
          again = false
          go()
        }
      })
  }
  return go
}

export function ThreadListProvider({
  children,
}: {
  children: React.ReactNode
}) {
  // The list starts once for the window and outlives this provider.
  const [value] = React.useState(() => {
    const list = appThreadList()
    // The open card of each thread that the page follows (spec 5.10), so
    // its row says "Question" or "Approval" as the card does.
    const cards = new Map<string, OpenCard>()
    const reportOpenCard = (thread: string, card: OpenCard | null) => {
      const had = cards.get(thread) ?? null
      if (had?.kind === card?.kind && had?.id === card?.id) return
      if (card === null) cards.delete(thread)
      else cards.set(thread, card)
      list.setOpenCards(new Map(cards))
    }
    return { list, refreshHost: coalesce(() => list.refresh()), reportOpenCard }
  })
  return (
    <ThreadListContext.Provider value={value}>
      {children}
    </ThreadListContext.Provider>
  )
}

function useThreadListContext() {
  const value = React.useContext(ThreadListContext)
  if (value === null) throw new Error("No ThreadListProvider above.")
  return value
}

/** The store, for its actions: seen, snooze, wake. */
export function useThreadList(): ThreadList {
  return useThreadListContext().list
}

/**
 * Gives the list the open card of a thread that the page follows, until the
 * page leaves it. Outside the shell, it does nothing.
 */
export function useReportOpenCard(thread: string, card: OpenCard | null) {
  const report = React.useContext(ThreadListContext)?.reportOpenCard
  React.useEffect(() => {
    report?.(thread, card)
  }, [report, thread, card])
  React.useEffect(() => () => report?.(thread, null), [report, thread])
}

/** Reads the host threads again. A host thread list has no stream. */
export function useRefreshHostThreads(): () => void {
  return useThreadListContext().refreshHost
}

/**
 * True when a host source answers: the hub of the browser build, whose marks
 * can have an image. The shell has no hub yet (desktop shell spec 5.4).
 */
export function useHasHub(): boolean {
  const snapshot = useThreadListSnapshot()
  return snapshot.sources.some(
    (source) => source.config.kind !== "runner" && source.connection === "open",
  )
}

/** The snapshot of the list. It changes when a source changes. */
export function useThreadListSnapshot(): ThreadListSnapshot {
  const { list } = useThreadListContext()
  return React.useSyncExternalStore(
    list.subscribe,
    list.snapshot,
    list.snapshot,
  )
}
