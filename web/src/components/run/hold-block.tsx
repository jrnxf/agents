import { HoldCard } from "./failure-view"
import { causeView } from "@/api/failure-cause"
import { Message } from "@/components/ai/message"
import { useNow } from "@/hooks/use-now"

import type { ApiRun } from "@platform/http/api-types"

/**
 * A queued run that a limit holds: one amber card that says when the run
 * starts.
 */
export function HoldBlock({ run }: { run: ApiRun }) {
  const now = useNow()
  if (run.hold === null) return null
  const view = causeView({
    cause: run.hold,
    step: null,
    stepCopyOk: false,
    pool: run.pool,
    agentId: run.agentId,
    request: null,
    endedAt: null,
    queued: true,
    now,
  })
  return (
    <Message from="assistant" data-slot="hold-block">
      <HoldCard view={view} runId={run.id} />
    </Message>
  )
}
