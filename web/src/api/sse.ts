// The agents side of the SSE streams (spec 5.4): the session of a chat, and
// the stream of the live runs. The session stream itself is chat code
// (@jrnxf/agents/chat/client), and the agents source gives it the runs of the
// chat (./session-source).
import {
  initialRunView,
  openStream,
  segmentOf,
  useSession,
  type Connection,
  type RunView,
  type SessionView,
} from "@jrnxf/agents/chat/client"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import * as React from "react"

import { keys } from "./keys"
import { refresh } from "./refresh"
import { workspaceChanged } from "./run-changed"
import { chainSource, oneRun, type ChainRuns } from "./session-source"

import type {
  ApiLiveFrame,
  ApiLiveRun,
  ApiRunState,
  RunDetailResponse,
} from "@platform/http/api-types"

/* ------------------------------------------------------------------
   The session of a chat
------------------------------------------------------------------ */

function isRunDetail(data: unknown): data is RunDetailResponse {
  return (
    typeof data === "object" &&
    data !== null &&
    "chain" in data &&
    Array.isArray(data.chain) &&
    "run" in data
  )
}

/**
 * The runs of a chat from the query cache: the longest list that a loaded
 * run row of the chat has. A new run of the chat refreshes the rows that
 * show it, so the list grows with them.
 */
export function cachedChain(client: QueryClient, chain: string): ChainRuns {
  return {
    runs() {
      let best: readonly string[] = []
      for (const [, data] of client.getQueriesData({
        queryKey: keys.allRuns,
      })) {
        if (!isRunDetail(data) || data.run.chain !== chain) continue
        if (data.chain.length > best.length) {
          best = data.chain.map((entry) => entry.id)
        }
      }
      return best
    },
    changed: (signal) =>
      new Promise((resolve) => {
        const done = () => {
          stop()
          signal.removeEventListener("abort", done)
          resolve()
        }
        const stop = client.getQueryCache().subscribe((event) => {
          if (event.type !== "updated") return
          if (event.query.queryKey[0] !== keys.allRuns[0]) return
          done()
        })
        if (signal.aborted) done()
        else signal.addEventListener("abort", done, { once: true })
      }),
  }
}

/**
 * The session of one chat: its runs as one stream, from the newest run on.
 * Each run is a segment of the view. The subscription goes on with each new
 * run of the chat, so the caller keys the component that uses it by the
 * chat. The page reads the runs before the newest on its own
 * (`endedRunQuery`).
 */
export function useChatSession(chain: string): {
  view: SessionView
  connection: Connection
} {
  const client = useQueryClient()
  const source = React.useMemo(
    () => chainSource(cachedChain(client, chain)),
    [client, chain],
  )
  const { view, connection } = useSession(source)
  return { view, connection }
}

/**
 * The state of one run, built from its stream, with no run after it. The
 * caller passes `key={runId}` to the component that uses it.
 */
export function useRunStream(runId: string): {
  view: RunView
  connection: Connection
} {
  const source = React.useMemo(() => chainSource(oneRun(runId)), [runId])
  const { view, connection } = useSession(source)
  return {
    view: segmentOf(view, runId)?.view ?? emptyRunView,
    connection,
  }
}

const emptyRunView = initialRunView()

/* ------------------------------------------------------------------
   The live runs stream
------------------------------------------------------------------ */

export const initialLiveRuns: ApiLiveRun[] = []

const endedStates = new Set<ApiRunState>(["succeeded", "failed", "cancelled"])

/** The live runs, oldest first. A new snapshot replaces the whole list. */
export function reduceLiveRuns(
  runs: ApiLiveRun[],
  frame: ApiLiveFrame,
): ApiLiveRun[] {
  switch (frame.type) {
    case "snapshot":
      return frame.runs
    case "run": {
      const known = runs.some((r) => r.id === frame.run.id)
      if (endedStates.has(frame.run.state)) {
        return known ? runs.filter((r) => r.id !== frame.run.id) : runs
      }
      return known
        ? runs.map((r) => (r.id === frame.run.id ? frame.run : r))
        : [...runs, frame.run]
    }
    case "step": {
      if (!runs.some((r) => r.id === frame.runId)) return runs
      return runs.map((r) =>
        r.id === frame.runId ? { ...r, step: frame.step } : r,
      )
    }
    case "tickets":
      // No run changed. The hook refreshes the tickets.
      return runs
    case "workspace":
      // An ended run, so it is not in the list. The hook reads it again.
      return runs
  }
}

// Each frame type of `/api/events`. EventSource hands the hook only the
// frames whose name it listens to, so a type left out here is dropped with
// no error. The `satisfies` fails the typecheck when one is missing.
const liveFrames = {
  snapshot: true,
  run: true,
  step: true,
  tickets: true,
  workspace: true,
} as const satisfies Record<ApiLiveFrame["type"], true>

const liveEventNames = Object.keys(liveFrames) as ApiLiveFrame["type"][]

const liveFrameTypes = new Set<string>(liveEventNames)

export function parseLiveFrame(
  event: string,
  raw: string,
): ApiLiveFrame | null {
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null
  }
  if (!("type" in data) || data.type !== event || !liveFrameTypes.has(event)) {
    return null
  }
  // The server wrote the frame. Only its name was checked above.
  return data as ApiLiveFrame
}

/**
 * True for each snapshot after the first of one stream: the stream was down,
 * and a run may have ended in the gap that no `run` frame reports.
 */
export function snapshotWatch(): (frame: ApiLiveFrame) => boolean {
  let seen = false
  return (frame) => {
    if (frame.type !== "snapshot") return false
    const again = seen
    seen = true
    return again
  }
}

/**
 * The live runs: queued, running and waiting. `onRunChange` runs for each
 * `run` frame, so the caller can refresh its stored lists. A `workspace`
 * frame refreshes the caches that show the workspace. `onResync` runs for
 * each snapshot after the first: runs that ended while the stream was down
 * sent no `run` frame.
 */
export function useLiveRuns(
  onRunChange?: (run: ApiLiveRun) => void,
  onResync?: () => void,
): {
  runs: ApiLiveRun[]
  connection: Connection
} {
  const [runs, dispatch] = React.useReducer(reduceLiveRuns, initialLiveRuns)
  const [connection, setConnection] = React.useState<Connection>("connecting")
  const client = useQueryClient()
  const callback = React.useRef(onRunChange)
  const resyncCallback = React.useRef(onResync)
  React.useEffect(() => {
    callback.current = onRunChange
    resyncCallback.current = onResync
  })

  React.useEffect(() => {
    const isResync = snapshotWatch()
    return openStream({
      url: () => "/api/events",
      names: liveEventNames,
      onFrame: (name, event) => {
        const frame = parseLiveFrame(name, event.data)
        if (frame === null) return "continue"
        dispatch(frame)
        if (frame.type === "run") callback.current?.(frame.run)
        // The end kept the workspace after the `run` frame of the end, so
        // the run row has its keep time only now. Only the caches that show
        // the workspace load again.
        if (frame.type === "workspace") {
          workspaceChanged(client, {
            runId: frame.runId,
            agentId: frame.agentId,
          })
        }
        // A write of the ticket loop: the Tickets card reads its lists again.
        if (frame.type === "tickets") void refresh(client, keys.tickets)
        if (isResync(frame)) resyncCallback.current?.()
        return "continue"
      },
      onConnection: setConnection,
    })
  }, [client])

  return { runs, connection }
}
