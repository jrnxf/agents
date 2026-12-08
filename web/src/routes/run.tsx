import {
  initialRunView,
  segmentOf,
  type Connection,
  type SessionView,
} from "@jrnxf/agents/chat/client"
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
import { useChatSession } from "@/api/sse"
import { RunSkeleton } from "@/app/skeletons"
import { PageHeader } from "@/components/page"
import { RunView } from "@/components/run/run-view"
import { useWatchRun } from "@/hooks/use-watch-run"

/** How long the page waits for the rows of the earlier runs at most. */
const EARLIER_WAIT_MS = 3_000

/** The session of the chat: one stream for all its runs. */
type ChatSession = { view: SessionView; connection: Connection }

/** The run screen. It reads the run row from the API and the steps from the session. */
export function RunPage({
  runId,
  session,
  outgoing = false,
  onReady,
}: {
  runId: string
  session: ChatSession
  /** The thread moves on to a newer run, which loads behind this one. */
  outgoing?: boolean
  /** Runs once the page shows the run, not its skeleton. */
  onReady?: () => void
}) {
  return (
    <RunPageBody
      key={runId}
      runId={runId}
      session={session}
      outgoing={outgoing}
      onReady={onReady}
    />
  )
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
    <RunStage
      chain={first.data.run.chain}
      runId={threadRunOf(first.data, threadId)}
    />
  )
}

/**
 * Shows one run of a thread, and moves to the next one in place. When the run
 * id changes (a follow-up), the new run loads behind the shown one, and the
 * swap waits until the new run can show. So the page never drops to a
 * skeleton, and the composer never goes away. The caller keys this stage by
 * the thread, so the state is of one thread. The stage holds one session of
 * the thread, so a follow-up goes on in the same stream.
 */
export function RunStage({
  chain,
  runId: target,
  onShow,
}: {
  /** The thread: the id of its first run. */
  chain: string
  runId: string
  /** Runs when a swap brings a new run to the front. */
  onShow?: (runId: string) => void
}) {
  const session = useChatSession(chain)
  const [current, setCurrent] = React.useState(target)
  // Only a swap counts: a new onShow alone must not report the run again.
  const shown = React.useRef(current)
  React.useEffect(() => {
    if (shown.current === current) return
    shown.current = current
    onShow?.(current)
  }, [current, onShow])
  const runIds = current === target ? [target] : [current, target]
  return (
    <div className="relative h-full min-h-0">
      {runIds.map((runId) => {
        const behind = runId !== current
        return (
          // One key per run, so the run that loaded behind keeps its state
          // when it comes to the front.
          <div
            key={runId}
            // The run on screen stays live until the swap: inert would take
            // the focus from the composer and close the phone keyboard.
            inert={behind}
            aria-hidden={behind || undefined}
            className={behind ? "invisible absolute inset-0" : "h-full min-h-0"}
          >
            <React.Suspense fallback={behind ? null : <RunSkeleton />}>
              <RunPage
                runId={runId}
                session={session}
                outgoing={runId !== target}
                onReady={behind ? () => setCurrent(runId) : undefined}
              />
            </React.Suspense>
          </div>
        )
      })}
    </div>
  )
}

/**
 * The page of one run, at its own link. The page of the tip follows its
 * thread as the thread page does: a follow-up sent here swaps the new run in
 * place, and the link then moves to it with a history replace. A move of the
 * route at once would wait for its loader, which shows the skeleton. The
 * page of an earlier run stays on that run.
 */
export function RunLinkPage({
  runId,
  onMove,
}: {
  runId: string
  /** Moves the link to the run that the page now shows. */
  onMove: (runId: string) => void
}) {
  const row = useSuspenseRun(runId).data
  const tip = threadRunOf(row, runId)
  // The run that the page goes to. It follows the tip only while it is the
  // tip, and a new link resets it.
  const [seen, setSeen] = React.useState({ runId, tip, target: runId })
  let target = seen.target
  if (seen.runId !== runId || seen.tip !== tip) {
    const follows = seen.runId === runId && seen.tip === seen.target
    target = follows ? tip : runId
    setSeen({ runId, tip, target })
  }
  const onShow = React.useCallback(
    (shown: string) => {
      if (shown !== runId) onMove(shown)
    },
    [runId, onMove],
  )
  return <RunStage chain={row.run.chain} runId={target} onShow={onShow} />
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

const emptyRunView = initialRunView()

function RunPageBody({
  runId,
  session,
  outgoing,
  onReady,
}: {
  runId: string
  session: ChatSession
  outgoing: boolean
  onReady: (() => void) | undefined
}) {
  const client = useQueryClient()
  // The route loader fetched both, so these do not suspend on a normal open.
  const run = useSuspenseRun(runId)
  const agents = useSuspenseAgents()
  const { connection } = session
  const segment = segmentOf(session.view, runId)
  const view = segment?.view ?? emptyRunView
  // No push about this run while the page shows it.
  useWatchRun(runId)
  // The earlier runs of the chat show above this run (interactive session
  // 5.1). Each one has ended, so its row does not change. An earlier run whose
  // row fails to load is left out, and its row holds the page for a short
  // time only.
  const earlierIds = earlierRuns(run.data.chain, runId)
  const earlierRows = useQueries({
    // No retry: a failed earlier run is left out at once.
    queries: earlierIds.map((id) => ({ ...runQuery(id), retry: false })),
  })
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

  // The steps come from the session. Until the replay of this run is
  // complete, the transcript would play the history as live text, so the
  // skeleton holds the place. The session loads the runs of the chat at the
  // same time and gives them in order, so an earlier run adds no replay time
  // of its own. An earlier run that fails is left out at once, and shows
  // when a later subscription loads it (web/src/api/session-source.ts). An
  // earlier run that does not answer holds the page for up to 10 s, and each
  // three such runs add up to 10 s more.
  const earlierReady = earlierIds.every((_, index) => {
    const query = earlierRows[index]
    return query?.isError === true || query?.data !== undefined
  })
  const loading =
    connection !== "not_found" &&
    (segment?.replayed !== true || (!earlierReady && !waited))
  React.useEffect(() => {
    if (!loading) onReady?.()
  }, [loading, onReady])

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
  if (loading) return <RunSkeleton />
  const earlier = new Map(
    earlierIds.flatMap((id, index) => {
      const stream = segmentOf(session.view, id)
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
        // A run that the thread leaves keeps its composer until the swap, so
        // the bottom of the page does not move.
        chat={{
          chain: run.data.chain,
          tip: outgoing ? runId : run.data.tip,
          earlier,
        }}
      />
    </div>
  )
}
