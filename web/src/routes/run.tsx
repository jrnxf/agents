import * as React from "react"
import { useQueryClient } from "@tanstack/react-query"

import { useSuspenseAgents, useSuspenseRun } from "@/api/queries"
import { keys } from "@/api/keys"
import { refresh } from "@/api/refresh"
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
        failedRequest={run.data.failedRequest}
        view={view}
        agentModel={agent?.kind === "agent" ? agent.model : null}
        connection={connection}
      />
    </div>
  )
}
