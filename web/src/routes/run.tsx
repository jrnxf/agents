import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"

import { useSuspenseAgents, useSuspenseRun } from "@/api/queries"
import { runChanged } from "@/api/run-changed"
import { useRunStream } from "@/api/sse"
import { RunSkeleton } from "@/app/skeletons"
import { PageHeader } from "@/components/page"
import { RunView } from "@/components/run/run-view"

/** The run screen. It reads the run row from the API and the steps from the stream. */
export function RunPage({ runId }: { runId: string }) {
  // The stream keeps its state, so a new run id needs a new component.
  return <RunPageBody key={runId} runId={runId} />
}

function RunPageBody({ runId }: { runId: string }) {
  const client = useQueryClient()
  // The route loader fetched both, so these do not suspend on a normal open.
  const run = useSuspenseRun(runId)
  const agents = useSuspenseAgents()
  const { view, connection } = useRunStream(runId)
  const ended = view.ended
  // The agent of a run stays the same, so it does not run the effect again.
  const agentId = run.data.run.agentId
  React.useEffect(() => {
    // The run row holds the end time, the cost and the failed step.
    if (ended) runChanged(client, { runId, agentId })
  }, [ended, client, runId, agentId])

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
  if (connection === "connecting" && view.lastSeq === 0) {
    return <RunSkeleton />
  }
  const row = run.data.run
  const agent = agents.data.find((entry) => entry.id === row.agentId)
  return (
    <div data-screen="run" className="h-full min-h-0">
      <RunView
        run={row}
        view={view}
        agentModel={agent?.kind === "agent" ? agent.model : null}
        connection={connection}
      />
    </div>
  )
}
