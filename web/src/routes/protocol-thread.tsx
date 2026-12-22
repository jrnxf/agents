// The page of a thread of the protocol source. One route,
// `/threads/$threadId`, serves each thread: the thread source decides if an
// id opens the thread view or the run page (thread screens spec 6.3, item
// 8). The thread route opens this page when the source holds the id.
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { protocolThreadsQuery } from "@/api/protocol-source"
import { RunSkeleton } from "@/app/skeletons"
import { useThreadListSnapshot } from "@/app/thread-list"
import {
  blocksThread,
  RunnerDownNotice,
  useRunnerView,
} from "@/components/runner-state"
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
  // The info and the summaries come from the thread list of the window,
  // which follows the runner: they keep their last value while the runner
  // is down, and a pull request that changes shows at once. The summaries
  // give the panel the pull requests (a gap field) and the child threads.
  const snapshot = useThreadListSnapshot()
  const info =
    snapshot.sources.find((state) => state.config.kind === "runner")?.info ??
    null
  const summaries = React.useMemo(
    () =>
      snapshot.all
        .filter((thread) => thread.sourceKind === "runner")
        .map((thread) => thread.summary),
    [snapshot.all],
  )
  const runner = useRunnerView()
  const down = blocksThread(runner) ? (
    <RunnerDownNotice view={runner} />
  ) : undefined
  const source = React.useMemo(
    () => client.thread(threadId),
    [client, threadId],
  )
  // The pages before the tail of the view (thread protocol 5.14), and the
  // summary that gives the title and the place until the first page loads.
  const history = React.useCallback(
    (before: string, signal: AbortSignal) =>
      client.history(threadId, before, signal),
    [client, threadId],
  )
  const summary = summaries.find((thread) => thread.id === threadId)
  const slots = React.useMemo(
    () => ({
      cards: <ThreadCards client={client} threadId={threadId} />,
      planLine: <ThreadPlanLine />,
      // No key here: the route keys this whole page by the thread, so a
      // child-thread link drops the pick and the failure of the thread before.
      // A key on the composer would also repeat the key of the turns that
      // sit beside it in the thread view.
      composer: <ThreadComposer client={client} threadId={threadId} />,
      panel: (
        <ThreadPanel
          client={client}
          threadId={threadId}
          summaries={summaries}
        />
      ),
    }),
    [client, threadId, summaries],
  )
  const withDown = down === undefined ? slots : { ...slots, down }
  return (
    <ThreadActionsProvider client={client} threadId={threadId}>
      <ThreadView
        source={source}
        history={history}
        summary={summary}
        info={info}
        threadId={threadId}
        slots={withDown}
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
