import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"

import { keys, useAgents, useRun } from "@/api/queries"
import { useRunStream } from "@/api/sse"
import { RunView } from "@/components/run/run-view"

/** The run screen. It reads the run row from the API and the steps from the stream. */
export function RunPage({ runId }: { runId: string }) {
  // The stream keeps its state, so a new run id needs a new component.
  return <RunPageBody key={runId} runId={runId} />
}

function RunPageBody({ runId }: { runId: string }) {
  const client = useQueryClient()
  const run = useRun(runId)
  const agents = useAgents()
  const { view, connection } = useRunStream(runId)
  const ended = view.ended
  React.useEffect(() => {
    // The run row holds the end time, the cost and the failed step.
    if (ended) void client.invalidateQueries({ queryKey: keys.run(runId) })
  }, [ended, client, runId])

  if (connection === "not_found") {
    return (
      <p className="px-6 py-5 text-[0.8125rem] text-muted-foreground">
        This run was not found.
      </p>
    )
  }
  if (run.data === undefined) {
    return (
      <p className="px-6 py-5 text-[0.8125rem] text-muted-foreground">
        {run.isPending ? "Loading the run." : (run.error?.message ?? "")}
      </p>
    )
  }
  const row = run.data.run
  const agent = agents.data?.find((entry) => entry.id === row.agentId)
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
