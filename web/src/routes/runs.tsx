// The Runs screen (spec 7): the thread feed of all agents, with the agent of
// each thread. The header holds the views, the Filter menu and the Display
// menu. The feed itself is the one of the agent page.
import * as React from "react"

import { useSuspenseAgents } from "@/api/queries"
import { PageHeader } from "@/components/page"
import {
  FeedBody,
  FeedToolbar,
  useFeedState,
  type FeedScope,
} from "@/components/runs-feed"

export function RunsScreen() {
  const { data: agents } = useSuspenseAgents()
  const ids = React.useMemo(
    () =>
      agents
        .filter((agent) => agent.kind !== "placeholder")
        .map((agent) => agent.id),
    [agents],
  )
  const scope = React.useMemo<FeedScope>(
    () => ({ agent: "", agents: ids }),
    [ids],
  )
  const state = useFeedState(scope)
  return (
    <div data-screen="runs" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Runs" toolbar={<FeedToolbar state={state} />} />
      <FeedBody state={state} agentColumn />
    </div>
  )
}
