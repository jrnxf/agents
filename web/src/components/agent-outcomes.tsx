import { formatDuration } from "@jrnxf/agents/chat/client"
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { agentOutcomesQuery, type OutcomeWindow } from "@/api/queries"
import { formatCost } from "@/api/view"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { Skeleton } from "@/components/ui/skeleton"

import type { ApiAgentOutcomes } from "@platform/http/api-types"

const windows = ["7d", "30d", "all"] as const

function duration(ms: number) {
  const minutes = Math.round(ms / 60_000)
  return minutes === 0 ? "0m" : formatDuration(minutes * 60)
}

function Metric({
  label,
  value,
  detail,
}: {
  label: string
  value: string | number | undefined
  detail: string | undefined
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs leading-4 text-muted-foreground">{label}</dt>
      <dd className="flex h-6 items-center text-base font-medium num">
        {value ?? <Skeleton className="h-4 w-14" />}
      </dd>
      <dd
        className="h-8 text-xs leading-4 text-muted-foreground num @5xl:h-4"
        title={detail}
      >
        {detail ?? <Skeleton className="h-3 w-24 max-w-full" />}
      </dd>
    </div>
  )
}

export function OutcomesStrip({
  data,
  window = "7d",
  onChange,
}: {
  data?: ApiAgentOutcomes | undefined
  window?: OutcomeWindow
  onChange?: (value: OutcomeWindow) => void
}) {
  const pulls = data?.pullRequests
  const time = data?.time
  return (
    <div className="@container shrink-0 px-6 pb-4">
      <div className="grid grid-cols-2 items-center gap-x-3 gap-y-3 @2xl:grid-cols-3 @5xl:grid-cols-[1fr_1fr_1.2fr_1.7fr_1fr_auto]">
        <dl
          className="contents"
          aria-label="Run outcomes"
          aria-busy={data === undefined ? true : undefined}
        >
          <Metric
            label="Runs"
            value={data?.runs.total}
            detail={
              data &&
              `${data.runs.succeeded} passed · ${data.runs.failed} failed`
            }
          />
          <Metric
            label="Cost"
            value={data && formatCost(data.costUsd)}
            detail={
              data &&
              `${data.usdPerMergedPullRequest === null ? "—" : formatCost(data.usdPerMergedPullRequest)} per merge`
            }
          />
          <Metric
            label="Pull requests"
            value={pulls && `${pulls.merged} merged`}
            detail={pulls && `${pulls.closed} closed · ${pulls.open} open`}
          />
          <Metric
            label="Waited on you"
            value={time && duration(time.waitedOnOwnerMs)}
            detail={
              time &&
              `${duration(time.workedMs)} work · ${duration(time.queuedMs)} queued`
            }
          />
          <Metric
            label="Handoffs"
            value={data && `${data.handoffs.offered} / ${data.handoffs.taken}`}
            detail="Offered / taken"
          />
        </dl>
        <SegmentedControl
          size="sm"
          role="group"
          aria-label="Outcome window"
          className="justify-self-end"
        >
          {windows.map((value) => (
            <SegmentedControlItem
              key={value}
              aria-pressed={value === window}
              data-pressed={value === window ? "" : undefined}
              disabled={!onChange}
              onClick={() => onChange?.(value)}
            >
              {value === "all" ? "All" : value}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>
    </div>
  )
}

export function AgentOutcomes({ agentId }: { agentId: string }) {
  const [window, setWindow] = React.useState<OutcomeWindow>("7d")
  const query = useQuery(agentOutcomesQuery(agentId, window))
  if (query.isError && !query.data)
    return (
      <div className="px-6 pb-4 text-ui text-muted-foreground">
        Couldn’t read outcomes.{" "}
        <button className="underline" onClick={() => void query.refetch()}>
          Try again
        </button>
      </div>
    )
  return (
    <OutcomesStrip data={query.data} window={window} onChange={setWindow} />
  )
}
