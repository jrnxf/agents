import type { ApiRun } from "@platform/http/api-types"

import { causeView, nearTime } from "@/api/failure-cause"
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtHeader,
  ChainOfThoughtSteps,
} from "@/components/ai/chain-of-thought"
import { Message } from "@/components/ai/message"
import { useNow } from "@/hooks/use-now"
import { FailedCallStep, FixStep } from "./failure-view"

/**
 * Custom: a queued run that a limit holds. The held limit is a row of the
 * timeline, in amber, not red: nothing failed. The fix card under it says
 * when the run starts, and offers "Start past the limit" for a budget limit.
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
      <ChainOfThought defaultOpen>
        <ChainOfThoughtHeader>
          Waiting since {nearTime(run.createdAt, now)}
        </ChainOfThoughtHeader>
        <ChainOfThoughtContent>
          <ChainOfThoughtSteps>
            <FailedCallStep view={view} raw={[]} tone="held" />
            <FixStep view={view} tone="held" runId={run.id} />
          </ChainOfThoughtSteps>
        </ChainOfThoughtContent>
      </ChainOfThought>
    </Message>
  )
}
