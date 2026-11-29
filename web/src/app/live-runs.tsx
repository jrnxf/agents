import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { ApiLiveRun } from "@platform/http/api-types"

import { keys } from "@/api/queries"
import { useLiveRuns } from "@/api/sse"

const LiveRunsContext = React.createContext<ApiLiveRun[]>([])

/**
 * One `/api/events` stream for the whole shell. The sidebar and the home
 * "Now" list read it. A run change also refreshes the stored run lists, and
 * so does a snapshot after the stream came back.
 */
export function LiveRunsProvider({ children }: { children: React.ReactNode }) {
  const client = useQueryClient()
  const { runs } = useLiveRuns(
    (run) => {
      void client.invalidateQueries({ queryKey: keys.agentRuns(run.agentId) })
      void client.invalidateQueries({ queryKey: keys.allFeeds })
      // A run can write keys of the store of its agent.
      void client.invalidateQueries({ queryKey: keys.store(run.agentId) })
      void client.invalidateQueries({ queryKey: keys.run(run.id) })
      // A run of a schedule moves its next slot.
      void client.invalidateQueries({ queryKey: keys.schedule })
    },
    // A snapshot after a gap: any run may have ended unseen.
    () => {
      void client.invalidateQueries({ queryKey: keys.allAgentRuns })
      void client.invalidateQueries({ queryKey: keys.allStores })
      void client.invalidateQueries({ queryKey: keys.allRuns })
      void client.invalidateQueries({ queryKey: keys.schedule })
    }
  )
  return (
    <LiveRunsContext.Provider value={runs}>{children}</LiveRunsContext.Provider>
  )
}

export function useLive(): ApiLiveRun[] {
  return React.useContext(LiveRunsContext)
}
