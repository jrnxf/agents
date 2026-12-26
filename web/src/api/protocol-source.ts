// The thread source of the page that speaks the thread protocol. The desktop
// shell reads its runner through the bridge. A dev or test build serves the
// fake source in the page (`./thread-sources.ts` picks, for the list too). A
// production build in the browser has none yet. Without a source, each
// thread opens on the run page (thread screens spec 6.3, item 8).
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query"

import { shell } from "../lib/shell"
import { makeProtocolClient, type ProtocolClient } from "./protocol-client"
import { appThreadList, fakeSource, toBridge } from "./thread-sources"

import type { RunnerFolder } from "./workspace-view"

let loading: Promise<ProtocolClient | null> | null = null

async function load(): Promise<ProtocolClient | null> {
  if (shell) return makeProtocolClient(toBridge)
  // Vite makes this false in a production build, so the import and the fake
  // source leave the bundle (the package check proves it).
  if (import.meta.env.DEV) {
    const source = await fakeSource()
    return makeProtocolClient((request) => source.fetch(request))
  }
  return null
}

/**
 * True when the page has a protocol source: the shell, or a dev build. It
 * answers at once, so a pending page can take the shape of the page that
 * will open.
 */
export function hasProtocolSource(): boolean {
  return Boolean(shell) || import.meta.env.DEV
}

/** The protocol source of the page, or null. It loads once. */
export function protocolClient(): Promise<ProtocolClient | null> {
  loading ??= load()
  return loading
}

/** The source and its id, for the place pill ("This Mac"). */
export const protocolInfoQuery = queryOptions({
  queryKey: ["protocol", "info"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? null : client.info()
  },
  staleTime: Infinity,
})

/**
 * The summaries of the threads of the protocol source. The list leaves
 * archived threads out (protocol 5.21).
 */
export const protocolThreadsQuery = queryOptions({
  queryKey: ["protocol", "threads"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? [] : client.threads()
  },
})

/**
 * The providers of the protocol source (`GET /v1/providers`): if each one is
 * ready, and why not. The new thread screen and "This Mac" of Usage read it.
 */
export const protocolProvidersQuery = queryOptions({
  queryKey: ["protocol", "providers"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? [] : client.providers()
  },
})

/**
 * The repository list of the protocol source, with its trust marks
 * (`GET /v1/repositories`). Null for a source with no list. The new thread
 * page reads it for the trust step, and again after each mark.
 */
export const protocolRepositoriesQuery = queryOptions({
  queryKey: ["protocol", "repositories"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? null : client.repositories()
  },
})

/**
 * The folders of the runner's list that are on the Mac. Null: the source
 * has no list (a browser app, or a runner older than runner issue 12), or
 * the first read failed. The list only adds rows, so a failed first read
 * shows the screen without them at once, with no retry, instead of a
 * skeleton. A failed read again (after "Trust and add") keeps the last
 * rows: the caller shows the failure.
 */
export function useRunnerFolders(): RunnerFolder[] | null | undefined {
  const { data, isError } = useQuery({
    ...protocolRepositoriesQuery,
    enabled: hasProtocolSource(),
    retry: false,
    select: (rows) =>
      rows === null
        ? null
        : rows
            .filter((row) => row.exists)
            .map((row) => ({ folder: row.folder, repository: row.repository })),
  })
  if (!hasProtocolSource()) return null
  return isError && data === undefined ? null : data
}

/** The archived threads of the protocol source (`archived=only`). */
export const protocolArchivedThreadsQuery = queryOptions({
  queryKey: ["protocol", "threads", "archived"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? [] : client.threads("only")
  },
})

/**
 * Whether a thread id is one of the protocol source. The thread route asks
 * it first, and opens the run page for any other id.
 */
export async function isProtocolThread(
  queries: QueryClient,
  threadId: string,
): Promise<boolean> {
  // The thread list of the window follows the runner, so it holds each
  // thread of the source that it has read. A thread that it holds needs no
  // read: with 10,000 threads, the whole list is 6 MB, and its read and
  // parse held each thread open for about 1s at 4x CPU slowdown.
  const listed = appThreadList()
    .snapshot()
    .all.some(
      (thread) =>
        thread.sourceKind === "runner" && thread.summary.id === threadId,
    )
  if (listed) return true
  try {
    // A fresh list, so a thread that started since the last list counts.
    // In the browser, a source that fails does not hold the thread: the run
    // page opens, at once, with no retry.
    const fresh = { staleTime: 0, retry: false } as const
    const threads = await queries.fetchQuery({
      ...protocolThreadsQuery,
      ...fresh,
    })
    if (threads.some((thread) => thread.id === threadId)) return true
    // The list leaves archived threads out: the Archived view opens them.
    const archived = await queries.fetchQuery({
      ...protocolArchivedThreadsQuery,
      ...fresh,
    })
    return archived.some((thread) => thread.id === threadId)
  } catch {
    // In the shell, each thread is a thread of the runner: it has no host
    // threads (desktop shell spec 5.4). A runner that is down shows its
    // state in the thread view, which reads the thread again when it
    // answers, not "No thread has this id." (spec 5.5).
    return Boolean(shell)
  }
}
