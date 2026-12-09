import { Link } from "@tanstack/react-router"
import { ChartNoAxesColumnIcon } from "lucide-react"
import * as React from "react"

import { useUsage } from "@/api/queries"
import {
  resetLabel,
  ringOf,
  sevenDayWindow,
  wholePercent,
  type RingState,
} from "@/api/usage-view"
import { formatCost } from "@/api/view"
import { Meter } from "@/components/chat/meter"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

import type { UsageResponse } from "@platform/http/api-types"

const circumference = 2 * Math.PI * 5

/** A 14 px ring. `percent` fills it up to 100. */
export function UsageRing({
  percent,
  className,
}: {
  percent: number | null
  className?: string
}) {
  const filled = Math.min(100, Math.max(0, percent ?? 0)) / 100
  return (
    <svg
      aria-hidden
      viewBox="0 0 14 14"
      className={cn(
        "size-3.5 shrink-0 -rotate-90 fill-none stroke-[2.5]",
        className,
      )}
    >
      <circle cx="7" cy="7" r="5" className="stroke-foreground/12" />
      {filled > 0 && (
        <circle
          cx="7"
          cy="7"
          r="5"
          strokeLinecap="round"
          strokeDasharray={`${filled * circumference} ${circumference}`}
          className="stroke-foreground/75"
        />
      )}
    </svg>
  )
}

function Line({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="text-right">{children}</span>
    </div>
  )
}

function UsageDetails({
  usage,
  ring,
}: {
  usage: UsageResponse
  ring: RingState
}) {
  const { agentShare, ceiling } = usage.plan
  const week = sevenDayWindow(usage)
  const weekEnd = agentShare.periodFollowsPlan
    ? `resets ${resetLabel(agentShare.periodEnd)}`
    : "the last 7 days"
  const apiCap = usage.api.monthlyCreditUsd
  const capped = agentShare.capUsd !== null && agentShare.capUsd > 0
  return (
    <div data-panel="usage-popover" className="num">
      <Line label="Agents on the plan">
        <span className="text-muted-foreground">{weekEnd}</span>
      </Line>
      {capped ? (
        <>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-2xl/7 font-medium tracking-tight">
              {ring.percent}%
            </span>
            <span className="text-muted-foreground">
              {formatCost(agentShare.spentUsd)} of{" "}
              {formatCost(agentShare.capUsd ?? 0)}
            </span>
          </div>
          <Meter
            value={ring.percent ?? 0}
            label="Agents on the plan"
            className="my-1.5"
          />
        </>
      ) : (
        <p className="mt-1.5 mb-1.5 text-muted-foreground">
          {formatCost(agentShare.spentUsd)} spent. No agent share cap is set.
          Set AGENT_PLAN_USD_PER_WEEK.
        </p>
      )}
      <Line label="Account week">
        {week?.utilization != null
          ? `${wholePercent(week.utilization)}, safety stop at ${wholePercent(ceiling)}`
          : "No sample yet"}
      </Line>
      <hr className="-mx-3 my-2.5 border-border" />
      <Line label="API, this month">
        {formatCost(usage.api.spentUsd)} of {formatCost(apiCap)}
      </Line>
      <Meter
        label="API credits this month"
        value={apiCap > 0 ? (usage.api.spentUsd / apiCap) * 100 : 0}
        className="mt-1.5"
      />
    </div>
  )
}

/**
 * The Usage row of the sidebar. The ring sits at the right end with one
 * percent. The row keeps its height while the data loads. The details come in
 * a popover on hover and on keyboard focus.
 */
export function UsageNavLink({
  className,
  active,
}: {
  className: string
  active: boolean
}) {
  const { data: usage, isError } = useUsage()
  const ring = usage === undefined ? null : ringOf(usage)
  const link = (
    <Link
      to="/usage"
      data-nav="usage"
      data-active={active}
      className={className}
    />
  )
  const content = (
    <>
      <ChartNoAxesColumnIcon className="size-4 text-muted-foreground" />
      Usage
      <span
        data-slot="usage-ring"
        className="ml-auto flex h-5 items-center gap-1.5 text-[0.6875rem] text-muted-foreground num"
      >
        {ring === null ? (
          isError ? (
            // The read failed and no data came before it: a plain row.
            <b className="min-w-6 text-right text-xs font-medium text-foreground">
              -
            </b>
          ) : (
            <>
              <Skeleton className="size-3.5 rounded-full" />
              <Skeleton className="h-3 w-6" />
            </>
          )
        ) : (
          <>
            <UsageRing percent={ring.percent} />
            <b className="min-w-6 text-right text-xs font-medium text-foreground">
              {ring.percent === null ? "-" : `${ring.percent}%`}
            </b>
          </>
        )}
      </span>
    </>
  )
  if (usage === undefined || ring === null) {
    return React.cloneElement(link, undefined, content)
  }
  return (
    <HoverCard>
      <HoverCardTrigger delay={150} closeDelay={100} render={link}>
        {content}
      </HoverCardTrigger>
      <HoverCardContent
        side="right"
        align="start"
        sideOffset={16}
        alignOffset={-6}
        className="w-62 rounded-[10px] p-3 text-xs leading-5"
      >
        <UsageDetails usage={usage} ring={ring} />
      </HoverCardContent>
    </HoverCard>
  )
}
