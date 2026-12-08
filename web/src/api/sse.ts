// The agents side of the SSE streams (spec 5.4): the routes of the run
// stream, and the stream of the live runs. The run stream itself is chat
// code (@jrnxf/agents/chat/client).
import {
  openStream,
  useChainStreams as useChatChainStreams,
  useRunStream as useChatRunStream,
  type ChainStream,
  type Connection,
  type RunRoutes,
  type RunView,
} from "@jrnxf/agents/chat/client"
import { useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { keys } from "./keys"
import { refresh } from "./refresh"
import { workspaceChanged } from "./run-changed"

import type {
  ApiLiveFrame,
  ApiLiveRun,
  ApiRunState,
} from "@platform/http/api-types"

/* ------------------------------------------------------------------
   The run stream
------------------------------------------------------------------ */

/** The routes of a run in the service. */
export const runRoutes: RunRoutes = {
  events: (runId) => `/api/runs/${encodeURIComponent(runId)}/events`,
  probe: (runId) => `/api/runs/${encodeURIComponent(runId)}`,
}

/**
 * The state of one run, built from its stream. The stream starts again when
 * `runId` changes, but the state does not reset, so the caller passes
 * `key={runId}` to the component that uses it.
 */
export function useRunStream(runId: string): {
  view: RunView
  connection: Connection
} {
  return useChatRunStream(runId, runRoutes)
}

/** The states of the earlier runs of a chat, by run id. */
export function useChainStreams(
  runIds: readonly string[],
): ReadonlyMap<string, ChainStream> {
  return useChatChainStreams(runIds, runRoutes)
}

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
