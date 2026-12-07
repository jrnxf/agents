import { useQueries, useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { earlierRuns } from "@/api/chat"
import { keys } from "@/api/keys"
import {
  runQuery,
  useMarkThreadSeen,
  useSuspenseAgents,
  useSuspenseRun,
} from "@/api/queries"
import { refresh } from "@/api/refresh"
import { useChainStreams, useRunStream } from "@/api/sse"
import { RunSkeleton } from "@/app/skeletons"
import { PageHeader } from "@/components/page"
import { RunView } from "@/components/run/run-view"
import { useWatchRun } from "@/hooks/use-watch-run"

/** How long the page waits for the earlier runs of the chat at most. */
const EARLIER_WAIT_MS = 3_000

/** The run screen. It reads the run row from the API and the steps from the stream. */
export function RunPage({ runId }: { runId: string }) {
  // The stream keeps its state, so a new run id needs a new component.
  return <RunPageBody key={runId} runId={runId} />
}

/**
 * The thread screen: the tip of the thread, with the earlier runs above it.
 * The id is the first run, and its row lists the runs of the thread. A new
 * run of the thread refreshes that row, so the page moves to the new run and
 * the link stays the same.
 */
export function ThreadPage({ threadId }: { threadId: string }) {
  const first = useSuspenseRun(threadId)
  return (
    // The row of a new run loads after the move, so its skeleton shows.
    <React.Suspense fallback={<RunSkeleton />}>
      <RunPage runId={threadRunOf(first.data, threadId)} />
    </React.Suspense>
  )
}

/**
 * The run that the thread page shows: the tip, which takes the next
 * follow-up. A later run that ended with no step of its own is not the tip,
 * as the composer shows only on the tip.
 */
export function threadRunOf(
  first: { chain: readonly { id: string }[]; tip: string | null },
  threadId: string,
): string {
  return first.tip ?? first.chain.at(-1)?.id ?? threadId
}

function RunPageBody({ runId }: { runId: string }) {
  const client = useQueryClient()
  // The route loader fetched both, so these do not suspend on a normal open.
  const run = useSuspenseRun(runId)
  const agents = useSuspenseAgents()
  const { view, connection } = useRunStream(runId)
  // No push about this run while the page shows it.
  useWatchRun(runId)
  // The earlier runs of the chat show above this run (interactive session
  // 5.1). Each one has ended, so its row does not change. An earlier run that
  // fails to load is left out: it never holds the page of this run.
  const earlierIds = earlierRuns(run.data.chain, runId)
  const earlierRows = useQueries({
    // No retry: a failed earlier run is left out at once.
    queries: earlierIds.map((id) => ({ ...runQuery(id), retry: false })),
  })
  const streams = useChainStreams(earlierIds)
  const [waited, setWaited] = React.useState(false)
  React.useEffect(() => {
    const timer = setTimeout(() => setWaited(true), EARLIER_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])
  // The owner sees the thread after the newest run failed, so the thread
  // leaves "Needs you" until a newer run fails. The page of the tip counts:
  // a newest run that failed before its first step is not the tip.
  const { mutate: markSeen } = useMarkThreadSeen()
  const chain = run.data.run.chain
  const newest = run.data.chain.at(-1)
  const seesFailure =
    newest?.state === "failed" &&
    (newest.id === runId || run.data.tip === runId)
  React.useEffect(() => {
    if (seesFailure) markSeen(chain)
  }, [seesFailure, chain, markSeen])
  const ended = view.ended
  React.useEffect(() => {
    // The run row holds the end time, the cost and the failed step. The live
    // frame of the shell marks the other caches of the run, so a second mark
    // here would load each of them two times.
    if (ended) void refresh(client, keys.run(runId))
  }, [ended, client, runId])
  // A sandbox run gets its tokens from the records of its model proxy, which
  // add them to the run row (M4 6.11). A new spend figure of the proxy says
  // that a request started or ended, so the row loads again.
  const spendUsd = view.totalCostUsd
  React.useEffect(() => {
    if (spendUsd > 0) void refresh(client, keys.run(runId))
  }, [spendUsd, client, runId])

  if (connection === "not_found") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title="Run" />
        <p className="px-6 py-5 text-[0.8125rem] text-muted-foreground">
          This run was not found.
        </p>
      </div>
    )
  }
  // The steps come from the stream. Until its first frame, the transcript
  // would be empty and then jump, so the skeleton holds the place.
  // An earlier run sends all its events, then `end`. The chat shows once
  // each of them did, so the runs above do not push this one down. A stream
  // that keeps failing holds the page for a short time only.
  const earlierReady = earlierIds.every((id, index) => {
    const stream = streams.get(id)
    const query = earlierRows[index]
    const rowDone = query?.isError === true || query?.data !== undefined
    const streamDone =
      stream?.view.ended === true || stream?.connection === "not_found"
    return rowDone && streamDone
  })
  if (
    (connection === "connecting" && view.lastSeq === 0) ||
    (!earlierReady && !waited)
  ) {
    return <RunSkeleton />
  }
  const earlier = new Map(
    earlierIds.flatMap((id, index) => {
      const stream = streams.get(id)
      const row = earlierRows[index]?.data?.run
      return stream === undefined || row === undefined || !stream.view.ended
        ? []
        : [[id, { run: row, view: stream.view }] as const]
    }),
  )
  const row = run.data.run
  const agent = agents.data.find((entry) => entry.id === row.agentId)
  return (
    <div data-screen="run" className="h-full min-h-0">
      <RunView
        run={row}
        failedRequest={run.data.failedRequest}
        view={view}
        agentModel={agent?.kind === "agent" ? agent.model : null}
        connection={connection}
        chat={{ chain: run.data.chain, tip: run.data.tip, earlier }}
      />
    </div>
  )
}
