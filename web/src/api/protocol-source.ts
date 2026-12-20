// The thread source of the page that speaks the thread protocol. A dev or
// test build serves the fake source in the page. A production build in the
// browser has none yet: the desktop shell gives its runner here later.
// Without a source, each thread opens on the run page (thread screens spec
// 6.3, item 8).
import { queryOptions, type QueryClient } from "@tanstack/react-query"

import { makeProtocolClient, type ProtocolClient } from "./protocol-client"

/** One request to the source of the page, as the runner server answers it. */
export type SourceFetch = (request: Request) => Promise<Response>

let loading: Promise<ProtocolClient | null> | null = null
let sourceFetch: SourceFetch | null = null

async function load(): Promise<ProtocolClient | null> {
  // Vite makes this false in a production build, so the import and the fake
  // source leave the bundle (the package check proves it).
  if (import.meta.env.DEV) {
    const { createFakeSource } = await import("./fake-source")
    const source = createFakeSource()
    // A dev check writes entries and states through it, from the console.
    Object.assign(globalThis, { fakeThreadSource: source })
    sourceFetch = (request) => source.fetch(request)
    return makeProtocolClient(sourceFetch)
  }
  return null
}

/** The protocol source of the page, or null. It loads once. */
export function protocolClient(): Promise<ProtocolClient | null> {
  loading ??= load()
  return loading
}

/**
 * The fetch of the protocol source of the page, or null with none. The
 * thread list reads the same source through it, so the sidebar and the
 * thread view show one runner.
 */
export async function protocolSourceFetch(): Promise<SourceFetch | null> {
  await protocolClient()
  return sourceFetch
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

/** The summaries of the threads of the protocol source. */
export const protocolThreadsQuery = queryOptions({
  queryKey: ["protocol", "threads"],
  queryFn: async () => {
    const client = await protocolClient()
    return client === null ? [] : client.threads()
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
  try {
    // A fresh list, so a thread that started since the last list counts.
    // A source that fails does not hold the thread: the run page opens,
    // at once, with no retry.
    const threads = await queries.fetchQuery({
      ...protocolThreadsQuery,
      staleTime: 0,
      retry: false,
    })
    return threads.some((thread) => thread.id === threadId)
  } catch {
    return false
  }
}
