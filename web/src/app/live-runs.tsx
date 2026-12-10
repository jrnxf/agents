import { useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { runChanged } from "@/api/run-changed"
import { useLiveRuns } from "@/api/sse"

import type { ApiLiveRun } from "@platform/http/api-types"

const LiveRunsContext = React.createContext<ApiLiveRun[]>([])

/**
 * One `/api/events` stream for the whole shell. The sidebar and the agent
 * tiles of Home read it. A run change also refreshes the stored run lists, and
 * so does a snapshot after the stream came back.
 */
export function LiveRunsProvider({ children }: { children: React.ReactNode }) {
  const client = useQueryClient()
  const { runs } = useLiveRuns(
    (run) =>
      runChanged(client, {
        runId: run.id,
        agentId: run.agentId,
        chain: run.chain,
        continues: run.continues,
      }),
    // A snapshot after a gap: any run may have ended unseen.
    () => runChanged(client),
  )
  return (
    <LiveRunsContext.Provider value={runs}>{children}</LiveRunsContext.Provider>
  )
}

export function useLive(): ApiLiveRun[] {
  return React.useContext(LiveRunsContext)
}
