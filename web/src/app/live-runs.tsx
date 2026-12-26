import { useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { runChanged } from "@/api/run-changed"
import { useLiveRuns } from "@/api/sse"
import { readsHost } from "@/lib/shell"

import type { ApiCredentialPause, ApiLiveRun } from "@platform/http/api-types"

import type { CredentialAction } from "@/api/credential-view"

const LiveRunsContext = React.createContext<ApiLiveRun[]>([])

const LiveReadyContext = React.createContext(true)

const CredentialsContext = React.createContext<{
  pools: ApiCredentialPause[]
  dispatch: React.Dispatch<CredentialAction>
}>({ pools: [], dispatch: () => undefined })

/**
 * One `/api/events` stream for the whole shell. The sidebar and the agent
 * tiles of Home read it, and the banner reads its paused pools. A run change
 * also refreshes the stored run lists, and so does a snapshot after the
 * stream came back.
 */
export function LiveRunsProvider({
  children,
  onThreadsChange,
}: {
  children: React.ReactNode
  /** A run or a thread changed: the host thread list reads again. */
  onThreadsChange?: () => void
}) {
  const client = useQueryClient()
  const { runs, credentials, dispatchCredentials, ready } = useLiveRuns(
    (run) => {
      runChanged(client, {
        runId: run.id,
        agentId: run.agentId,
        chain: run.chain,
        continues: run.continues,
      })
      onThreadsChange?.()
    },
    // A snapshot after a gap: any run may have ended unseen.
    () => {
      runChanged(client)
      onThreadsChange?.()
    },
    onThreadsChange,
    // The shell reads no host (desktop shell spec 5.4), so it has no stream.
    readsHost,
  )
  const paused = React.useMemo(
    () => ({ pools: credentials, dispatch: dispatchCredentials }),
    [credentials, dispatchCredentials],
  )
  return (
    <LiveRunsContext.Provider value={runs}>
      <LiveReadyContext.Provider value={ready}>
        <CredentialsContext.Provider value={paused}>
          {children}
        </CredentialsContext.Provider>
      </LiveReadyContext.Provider>
    </LiveRunsContext.Provider>
  )
}

export function useLive(): ApiLiveRun[] {
  return React.useContext(LiveRunsContext)
}

/**
 * The live runs are known: the first snapshot came, or the stream is down.
 * A screen that groups by live state waits for it, so a row does not move
 * to another group after the first paint.
 */
export function useLiveReady(): boolean {
  return React.useContext(LiveReadyContext)
}

/** The open pauses of the pools, and a dispatch for the answer of a check. */
export function usePausedPools(): {
  pools: ApiCredentialPause[]
  dispatch: React.Dispatch<CredentialAction>
} {
  return React.useContext(CredentialsContext)
}
