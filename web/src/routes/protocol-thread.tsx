// The page of a thread of the protocol source. One route,
// `/threads/$threadId`, serves each thread: the thread source decides if an
// id opens the thread view or the run page (thread screens spec 6.3, item
// 8). The thread route opens this page when the source holds the id.
import { useQuery, useSuspenseQuery } from "@tanstack/react-query"
import * as React from "react"

import { protocolInfoQuery, protocolThreadsQuery } from "@/api/protocol-source"
import { RunSkeleton } from "@/app/skeletons"
import { ThreadActionsProvider } from "@/components/thread/thread-actions"
import { ThreadCards } from "@/components/thread/thread-cards"
import { ThreadComposer } from "@/components/thread/thread-composer"
import { ThreadPanel } from "@/components/thread/thread-panel"
import { ThreadPlanLine } from "@/components/thread/thread-plan-line"
import { ThreadView, ThreadViewSkeleton } from "@/components/thread/thread-view"

import type { ProtocolClient } from "@/api/protocol-client"

export function ProtocolThreadPage({
  client,
  threadId,
}: {
  /** The client that the loader of the route loaded. */
  client: ProtocolClient
  threadId: string
}) {
  const { data: info } = useSuspenseQuery(protocolInfoQuery)
  // The summaries give the panel the pull requests (a gap field) and the
  // child threads. The loader of the route fetched them once: this read
  // does not follow `thread` frames, so a pull request that changes shows
  // on the next load only, until the page mounts the thread list store.
  const { data: summaries } = useSuspenseQuery(protocolThreadsQuery)
  const source = React.useMemo(
    () => client.thread(threadId),
    [client, threadId],
  )
  const slots = React.useMemo(
    () => ({
      cards: <ThreadCards client={client} threadId={threadId} />,
      planLine: <ThreadPlanLine />,
      composer: (
        <ThreadComposer key={threadId} client={client} threadId={threadId} />
      ),
      panel: (
        <ThreadPanel
          // A child-thread link keeps the page: the key drops the pick
          // and the failure of the thread before.
          key={threadId}
          client={client}
          threadId={threadId}
          summaries={summaries}
        />
      ),
    }),
    [client, threadId, summaries],
  )
  return (
    <ThreadActionsProvider client={client} threadId={threadId}>
      <ThreadView
        source={source}
        info={info}
        threadId={threadId}
        slots={slots}
      />
    </ThreadActionsProvider>
  )
}

/**
 * The pending page of the thread route, in the shape of the page that will
 * open: the thread view for a thread of the protocol source, else the run
 * page. Until the list of the source is known, the page stays blank, so the
 * owner never sees one skeleton swap for another.
 */
export function ThreadPending({ threadId }: { threadId: string }) {
  // The loader fetches the list. This reads the cache only.
  const { data: threads } = useQuery({
    ...protocolThreadsQuery,
    enabled: false,
  })
  if (threads === undefined) return <div aria-busy className="h-full" />
  return threads.some((thread) => thread.id === threadId) ? (
    <ThreadViewSkeleton />
  ) : (
    <RunSkeleton />
  )
}
