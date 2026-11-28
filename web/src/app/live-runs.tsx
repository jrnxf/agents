import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { ApiLiveRun } from "@platform/http/api-types"

import { keys } from "@/api/queries"
import { useLiveRuns } from "@/api/sse"

const LiveRunsContext = React.createContext<ApiLiveRun[]>([])

/**
 * One `/api/events` stream for the whole shell. The sidebar and the home
 * "Now" list read it. A run change also refreshes the stored run lists.
 */
export function LiveRunsProvider({ children }: { children: React.ReactNode }) {
  const client = useQueryClient()
  const { runs } = useLiveRuns((run) => {
    void client.invalidateQueries({ queryKey: keys.agentRuns(run.agentId) })
    void client.invalidateQueries({ queryKey: keys.run(run.id) })
  })
  return (
    <LiveRunsContext.Provider value={runs}>{children}</LiveRunsContext.Provider>
  )
}

export function useLive(): ApiLiveRun[] {
  return React.useContext(LiveRunsContext)
}
