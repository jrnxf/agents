import {
  initialRunView,
  segmentOf,
  type Connection,
  type RunView,
  type SessionView,
} from "@jrnxf/agents/chat/client"
import { SessionGoneError } from "@jrnxf/agents/chat/protocol"
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { earlierRunOf, earlierRuns, type MissingRun } from "@/api/chat"
import { keys } from "@/api/keys"
import {
  endedRunQuery,
  runQuery,
  useMarkThreadSeen,
  useRowEnd,
  useSuspenseAgents,
  useSuspenseRun,
  useThreadNeedKind,
} from "@/api/queries"
import { refresh } from "@/api/refresh"
import { useChatSession } from "@/api/sse"
import { runStateOf } from "@/api/transcript"
import { RunSkeleton } from "@/app/skeletons"
import { SendArrival } from "@/components/new-thread/send-motion"
import { PageHeader } from "@/components/page"
import {
  isChatTip,
  runComposerFace,
  runHasComposer,
} from "@/components/run/composer"
import { forgetDrawnFaces, threadFaceKey } from "@/components/run/kept-face"
import { RunView as RunScreen } from "@/components/run/run-view"
import { useWatchRun } from "@/hooks/use-watch-run"

import type { ApiRun } from "@platform/http/api-types"

/** The session of the chat: one stream for all its runs. */
type ChatSession = { view: SessionView; connection: Connection }

/** The run screen. It reads the run row from the API and the steps from the session. */
export function RunPage({
  runId,
  faceKey = runId,
  session,
  outgoing = false,
  onReady,
}: {
  runId: string
  /** The key of the face of its skeleton (RunSkeleton). */
  faceKey?: string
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
      faceKey={faceKey}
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
    // The send of the new thread page plays its last part here.
    <div className="relative h-full min-h-0">
      <RunStage
        chain={first.data.run.chain}
        runId={threadRunOf(first.data, threadId)}
        // The skeleton of the route drew the face of the thread, so the
        // skeletons of the run keep it.
        faceKey={threadFaceKey(threadId)}
      />
      <SendArrival threadId={threadId} />
    </div>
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
  faceKey: targetFace = target,
  onShow,
}: {
  /** The thread: the id of its first run. */
  chain: string
  runId: string
  /** The key of the face that the skeleton of the route drew for the run
   *  of `runId`, so each skeleton of one load draws one face. */
  faceKey?: string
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
        const faceKey = runId === target ? targetFace : runId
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
            <React.Suspense
              fallback={behind ? null : <RunSkeleton faceKey={faceKey} />}
            >
              <RunPage
                runId={runId}
                faceKey={faceKey}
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

const endedStates: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "cancelled",
])

/**
 * The earlier runs of the chat before the run of the page (interactive
 * session 5.1), each with its row and its events. The events of a run come
 * from the session when the session read the whole run (a run that ended
 * while the page was open), and else from a read of their own. Each read
 * tries again a few times, and a run that still fails shows as missing.
 */
function useEarlierRuns(
  ids: readonly string[],
  session: SessionView,
): {
  earlier: Map<string, { run: ApiRun; view: RunView }>
  missing: Map<string, MissingRun>
} {
  const fromSession = ids.map((id) => {
    const segment = segmentOf(session, id)
    return segment?.view.ended === true ? segment.view : undefined
  })
  const rows = useQueries({ queries: ids.map((id) => runQuery(id)) })
  const reads = useQueries({
    queries: ids.map((id, index) => ({
      ...endedRunQuery(id),
      enabled: fromSession[index] === undefined,
    })),
  })
  const earlier = new Map<string, { run: ApiRun; view: RunView }>()
  const missing = new Map<string, MissingRun>()
  for (const [index, id] of ids.entries()) {
    const row = rows[index]
    const read = reads[index]
    const state = earlierRunOf(
      { data: row?.data?.run, error: row?.error },
      { data: fromSession[index] ?? read?.data?.view, error: read?.error },
    )
    if (typeof state === "object") earlier.set(id, state)
    else if (state !== "gone") missing.set(id, state)
  }
  return { earlier, missing }
}

function RunPageBody({
  runId,
  faceKey,
  session,
  outgoing,
  onReady,
}: {
  runId: string
  faceKey: string
  session: ChatSession
  outgoing: boolean
  onReady: (() => void) | undefined
}) {
  const client = useQueryClient()
  // The route loader fetched both, so these do not suspend on a normal open.
  const run = useSuspenseRun(runId)
  const agents = useSuspenseAgents()
  const { connection } = session
  // The session follows the chat from its newest run. This run comes from
  // the session once the session read all of it. A run that ended before the
  // session started is not in it: the page reads it on its own, as an
  // earlier run (an old link, or a later run of the chat with no step).
  const segment = segmentOf(session.view, runId)
  const fromSession = segment?.replayed === true
  const isNewest = (run.data.chain.at(-1)?.id ?? runId) === runId
  const own = useQuery({
    ...endedRunQuery(runId),
    enabled:
      !fromSession &&
      endedStates.has(run.data.run.state) &&
      (!isNewest || session.view.live),
  })
  const view =
    (fromSession ? segment.view : own.data?.view) ??
    segment?.view ??
    emptyRunView
  const ready = fromSession || own.data !== undefined
  // The session follows the newest run, so its "not found" speaks of this
  // run only when this run is the newest.
  const gone =
    own.error instanceof SessionGoneError ||
    (isNewest && connection === "not_found" && !ready)
  const failed = !ready && own.isError && !gone
  // No push about this run while the page shows it.
  useWatchRun(runId)
  // The earlier runs of the chat show above this run (interactive session
  // 5.1). Each one holds its place while it loads, so the page of this run
  // never waits for them.
  const { earlier, missing } = useEarlierRuns(
    earlierRuns(run.data.chain, runId),
    session.view,
  )
  // The owner sees the thread after the newest run failed, or after the
  // sandbox refused a run of it a new host, so the thread leaves "Needs you"
  // until a newer run fails or meets a new host. The page of the tip counts:
  // a newest run that failed before its first step is not the tip.
  const { mutate: markSeen } = useMarkThreadSeen()
  const chain = run.data.run.chain
  const newest = run.data.chain.at(-1)
  const need = useThreadNeedKind(chain)
  const seesTip = newest?.id === runId || run.data.tip === runId
  const seesNeed = seesTip && (newest?.state === "failed" || need === "host")
  React.useEffect(() => {
    if (seesNeed) markSeen(chain)
  }, [seesNeed, chain, markSeen])
  const ended = view.ended
  React.useEffect(() => {
    // The run row holds the end time, the cost and the failed step. The live
    // frame of the shell marks the other caches of the run, so a second mark
    // here would load each of them two times.
    if (ended) void refresh(client, keys.run(runId))
  }, [ended, client, runId])
  // The run view waits for the row to show a failure (runStateOf), so a row
  // that did not load the end loads again until it has it.
  useRowEnd(runId, ended)
  // A sandbox run gets its tokens from the records of its model proxy, which
  // add them to the run row (M4 6.11). A new spend figure of the proxy says
  // that a request started or ended, so the row loads again. The worst cost
  // of the open requests changes at both, the spend only at an end.
  const spentUsd = view.totalCostUsd
  const heldUsd = view.heldUsd
  React.useEffect(() => {
    if (spentUsd > 0 || heldUsd > 0) void refresh(client, keys.run(runId))
  }, [spentUsd, heldUsd, client, runId])

  // Until the replay of this run is complete, the transcript would play the
  // history as live text, so the skeleton holds the place. The earlier runs
  // do not hold it.
  const loading = !ready && !gone && !failed
  React.useEffect(() => {
    if (!loading) onReady?.()
  }, [loading, onReady])
  React.useEffect(() => {
    if (!loading) forgetDrawnFaces([faceKey, runId, threadFaceKey(chain)])
  }, [loading, faceKey, runId, chain])

  if (gone || failed) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader title="Run" />
        <p className="px-6 py-5 text-[0.8125rem] text-muted-foreground">
          {gone
            ? "This run was not found."
            : "This run could not load. Reload to try again."}
        </p>
      </div>
    )
  }
  if (loading) {
    // The row tells the composer, so a first visit draws the right one.
    const row = run.data.run
    const state = runStateOf(row, view)
    const { placeholder, skills } = runComposerFace(row, state)
    const tip = isChatTip(
      runId,
      run.data.chain,
      outgoing ? runId : run.data.tip,
    )
    return (
      <RunSkeleton
        faceKey={faceKey}
        row={{
          composer: runHasComposer(row, state, tip),
          placeholder,
          skills,
        }}
      />
    )
  }
  const row = run.data.run
  const agent = agents.data.find((entry) => entry.id === row.agentId)
  return (
    <div data-screen="run" className="h-full min-h-0">
      <RunScreen
        run={row}
        failedRequest={run.data.failedRequest}
        reminder={run.data.reminder}
        view={view}
        agentModel={agent?.kind === "agent" ? agent.model : null}
        connection={connection}
        // A run that the thread leaves keeps its composer until the swap, so
        // the bottom of the page does not move.
        chat={{
          chain: run.data.chain,
          tip: outgoing ? runId : run.data.tip,
          earlier,
          missing,
        }}
      />
    </div>
  )
}
