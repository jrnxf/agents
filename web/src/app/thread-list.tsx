// The thread list of the page (desktop shell spec 5.22): one store of the
// shared thread list for the whole shell. The thin sidebar reads it, and the
// full list, the filter and the palette read the same store later. Its
// sources are in `@/api/page-sources`.
import {
  createThreadList,
  type Fetch,
  type StoragePort,
  type ThreadList,
  type ThreadListSnapshot,
} from "@jrnxf/agents/chat/client"
import * as React from "react"

import { PAGE_SOURCE, pageSources } from "@/api/page-sources"
import { protocolSourceFetch } from "@/api/protocol-source"
import { shell } from "@/lib/shell"

/** The network, and in a dev build the source of the page under its path. */
const pageFetch: Fetch = async (input, init) => {
  const url = new URL(input)
  if (import.meta.env.DEV && url.pathname.startsWith(`${PAGE_SOURCE}/`)) {
    const source = await protocolSourceFetch()
    if (source === null) {
      return Response.json(
        { code: "path_unknown", message: "No source in this page." },
        { status: 404 },
      )
    }
    url.pathname = url.pathname.slice(PAGE_SOURCE.length)
    return source(new Request(url, init))
  }
  return fetch(input, init)
}

/**
 * The local marks of this device: the seen marks, the snoozes of the Mac
 * threads. A browser with no storage keeps them until a reload.
 */
const storage: StoragePort = {
  get(key) {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value)
    } catch {
      // No storage: the mark lasts until a reload.
    }
  },
}

const ThreadListContext = React.createContext<{
  list: ThreadList
  /** Reads the host threads again, once at a time. */
  refreshHost: () => void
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
  const [value] = React.useState(() => {
    const list = createThreadList({
      sources: pageSources(window.location.origin, {
        dev: import.meta.env.DEV,
        inShell: shell !== undefined,
      }),
      storage,
      fetch: pageFetch,
    })
    return { list, refreshHost: coalesce(() => list.refresh()) }
  })
  React.useEffect(() => {
    const controller = new AbortController()
    void value.list.start(controller.signal)
    return () => controller.abort()
  }, [value])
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
