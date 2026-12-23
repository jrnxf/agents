// The Usage screen of the Workspace (desktop shell spec 5.13): a meter for
// the 5-hour window and the week of the plan, one for the API credits, and
// the spend of each agent against its budget. It reads the host API
// (`/api/usage`). A window with a runner adds "This Mac": each plan window of
// each provider of the runner (more drivers spec 5.8). The shell has no hub,
// so it shows "This Mac" alone. "This Mac" is the last part of the screen:
// the read can give more or fewer windows than its skeleton has, and then
// nothing on the screen moves.
import { useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import * as React from "react"

import {
  planLimitsQuery,
  useMacProviders,
  usePlanLimitsRead,
} from "@/api/limits"
import { codexSignInLine, limitMeters, skeletonMeters } from "@/api/limits-view"
import { protocolProvidersQuery } from "@/api/protocol-source"
import { useSuspenseUsage } from "@/api/queries"
import { readsMacRunner } from "@/api/runner-settings"
import { planWindow, resetWords, wholePercent } from "@/api/usage-view"
import { AT_BUDGET, formatCost } from "@/api/view"
import { usageDays } from "@/api/workspace-view"
import { Meter } from "@/components/chat/meter"
import { PageHeader, SectionLabel } from "@/components/page"
import { useRunnerView } from "@/components/runner-state"
import { Skeleton } from "@/components/ui/skeleton"
import { WorkspaceColumn } from "@/components/workspace/parts"
import { useMinute } from "@/hooks/use-minute"
import { readsHost } from "@/lib/shell"
import { cn } from "@/lib/utils"

import type {
  ApiAgentBudget,
  ApiPlanWindow,
  UsageResponse,
} from "@platform/http/api-types"

/** The parts of a meter card. The skeleton uses them too. */
export const meterBox = {
  grid: "grid gap-3 sm:grid-cols-3",
  card: "flex flex-col rounded-xl border bg-card px-3.5 pt-3 pb-3.5",
  title: "text-xs leading-4 text-muted-foreground",
  value: "mt-1.5 text-2xl leading-8 font-medium tracking-tight num",
  meter: "mt-2 h-1.5",
  note: "mt-2.5 truncate text-xs leading-4 text-muted-foreground num",
}

/** The columns of a row of spend: the agent, the bar, the cost, the budget. */
export const spendGrid =
  "grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)_4.5rem] items-center gap-x-2 @min-[22rem]:grid-cols-[minmax(0,7rem)_minmax(0,1fr)_3.75rem_7rem]"

/** A budget in two decimals at most: "$1.25", or "<$0.01" for a tiny one. */
function budgetCost(usd: number): string {
  return usd > 0 && usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`
}

function PlanMeter({
  usage,
  name,
  title,
  extra,
}: {
  usage: UsageResponse
  name: ApiPlanWindow["name"]
  title: string
  /**
   * Words at the right of the value, as "Agents $3.10 of $20.00". The note
   * under the bar has no room for them in a third of the page.
   */
  extra?: string
}) {
  const window = planWindow(usage, name)
  const percent = window === null ? null : (window.utilization ?? 0) * 100
  return (
    <section data-panel={`plan-${name}`} className={meterBox.card}>
      <h4 className={meterBox.title}>{title}</h4>
      <div className="flex items-baseline justify-between gap-3">
        <span
          className={cn(
            meterBox.value,
            percent === null && "text-muted-foreground",
          )}
        >
          {percent === null ? "—" : `${Math.round(percent)}%`}
        </span>
        {extra === undefined ? null : (
          <span
            data-slot="agent-share"
            className="truncate text-xs leading-4 text-muted-foreground num"
          >
            {extra}
          </span>
        )}
      </div>
      <Meter value={percent ?? 0} label={title} className={meterBox.meter} />
      <p className={meterBox.note}>
        {window === null
          ? "No sample of the account yet."
          : window.resetsAt === null
            ? "No reset time yet."
            : // oxlint-disable-next-line react/purity -- the note names the time left at this render
              resetWords(Date.parse(window.resetsAt), Date.now())}
      </p>
    </section>
  )
}

function ApiMeter({ usage }: { usage: UsageResponse }) {
  const { api } = usage
  // No credit set: no share to show, as PlanMeter shows a window with no
  // sample.
  const percent =
    api.monthlyCreditUsd > 0
      ? (api.spentUsd / api.monthlyCreditUsd) * 100
      : null
  const month = new Intl.DateTimeFormat("en-GB", {
    month: "long",
    timeZone: "UTC",
  }).format(new Date(api.periodStart))
  return (
    <section data-panel="api-credits" className={meterBox.card}>
      <h4 className={meterBox.title}>API · {month}</h4>
      <span
        className={cn(
          meterBox.value,
          percent === null && "text-muted-foreground",
        )}
      >
        {percent === null ? "—" : `${Math.round(percent)}%`}
      </span>
      <Meter
        value={percent ?? 0}
        label="API credits"
        className={meterBox.meter}
      />
      <p className={meterBox.note}>
        {percent === null
          ? `${formatCost(api.spentUsd)} spent. No monthly credit is set.`
          : `${formatCost(api.spentUsd)} of ${formatCost(api.monthlyCreditUsd)} in API credits`}
      </p>
    </section>
  )
}

/** One line of the safety stop of the plan. */
function SafetyLine({ usage }: { usage: UsageResponse }) {
  return (
    <p
      data-panel="safety-stop"
      className="mt-2.5 text-xs leading-5 text-muted-foreground num"
    >
      No agent run starts when the whole account is at{" "}
      {wholePercent(usage.plan.ceiling)} of a window. The costs are estimates.
    </p>
  )
}

function SpendRow({ budget, top }: { budget: ApiAgentBudget; top: number }) {
  const share = top > 0 ? (budget.spentUsd / top) * 100 : 0
  const over = budget.limitUsd > 0 && budget.spentUsd >= budget.limitUsd
  return (
    <Link
      to="/agents/$agentId"
      params={{ agentId: budget.agentId }}
      data-budget={budget.agentId}
      title={`${formatCost(budget.spentUsd)} of ${budgetCost(budget.limitUsd)} each ${budget.period}. ${AT_BUDGET[budget.atBudget]}`}
      className={cn(
        spendGrid,
        "h-8 rounded-md px-2 outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50",
      )}
    >
      <span className="truncate text-ui">{budget.agentId}</span>
      <span
        aria-hidden
        className="relative h-1.5 overflow-hidden rounded-full bg-fg7"
      >
        <span
          className={cn(
            "absolute inset-y-0 left-0 w-(--share) rounded-full",
            over ? "bg-attn" : "bg-muted-foreground",
          )}
          style={
            { "--share": `${Math.min(100, share)}%` } as React.CSSProperties
          }
        />
      </span>
      <span className={cn("text-right text-ui num", over && "text-attn")}>
        {formatCost(budget.spentUsd)}
      </span>
      <span className="hidden truncate text-right text-xs text-muted-foreground num @min-[22rem]:block">
        of {budgetCost(budget.limitUsd)} a {budget.period}
      </span>
    </Link>
  )
}

/** The spend of each agent of one pool, the largest first. */
function SpendGroup({
  title,
  note,
  budgets,
}: {
  title: string
  note: string
  budgets: ApiAgentBudget[]
}) {
  if (budgets.length === 0) return null
  const sorted = budgets.toSorted((a, b) => b.spentUsd - a.spentUsd)
  // The bars share one scale: the largest spend, or the largest budget.
  const top = Math.max(
    ...sorted.map((budget) => Math.max(budget.spentUsd, budget.limitUsd)),
  )
  return (
    <section data-panel="spend" className="@container min-w-0">
      <div className="flex h-7 items-center justify-between px-2">
        <SectionLabel>{title}</SectionLabel>
        <span className="text-xs text-muted-foreground">{note}</span>
      </div>
      <div className="flex flex-col">
        {sorted.map((budget) => (
          <SpendRow key={budget.agentId} budget={budget} top={top} />
        ))}
      </div>
    </section>
  )
}

/**
 * The agent share of the plan week, after the reset: " · Agents $3.10 of
 * $20.00". The cap is `AGENT_PLAN_USD_PER_WEEK`. With no cap, the spend
 * alone.
 */
function agentShareWords(usage: UsageResponse): string {
  const { spentUsd, capUsd } = usage.plan.agentShare
  return capUsd === null
    ? `Agents ${formatCost(spentUsd)}`
    : `Agents ${formatCost(spentUsd)} of ${formatCost(capUsd)}`
}

const breakdown = "mt-6 grid gap-7 @min-[44rem]:grid-cols-2"
const chart = "mt-1.5 grid h-[150px] grid-cols-7 items-end gap-2 px-2"

function DailyRuns({ usage }: { usage: UsageResponse }) {
  const days = usageDays(usage, useMinute())
  const total = usage.runsPerDay.reduce((sum, count) => sum + count, 0)
  return (
    <section data-panel="runs-per-day">
      <div className="flex h-7 items-center justify-between px-2">
        <SectionLabel>Runs per day</SectionLabel>
        <span className="text-xs text-muted-foreground num">
          {total} this week
        </span>
      </div>
      <ol className={chart}>
        {days.map((day) => (
          <li
            key={day.start}
            title={new Date(day.start).toLocaleString()}
            className="flex flex-col items-center gap-1 text-xs leading-4 text-muted-foreground num"
          >
            <span>{day.count}</span>
            <span
              aria-hidden
              className={cn(
                "h-(--bar) w-full max-w-7 rounded-t-xs bg-foreground",
                day.current ? "opacity-80" : "opacity-22",
              )}
              style={{ "--bar": `${110 * day.share}px` } as React.CSSProperties}
            />
            <span>{day.label}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

// "Week of Dec 14", as the owner's mock writes it.
const weekFormat = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
})

/** The grid of the meters of "This Mac": a provider has two windows. */
const macGrid = "grid gap-3 sm:grid-cols-2"

/** One card of the skeleton of a meter. */
function MeterSkeleton() {
  return (
    <div className={meterBox.card}>
      <span className="flex h-4 items-center">
        <Skeleton className="h-3 w-28" />
      </span>
      <span className="mt-1.5 flex h-8 items-center">
        <Skeleton className="h-6 w-14" />
      </span>
      <Skeleton className={meterBox.meter} />
      <span className="mt-2.5 flex h-4 items-center">
        <Skeleton className="h-3 w-24" />
      </span>
    </div>
  )
}

/**
 * The meters of "This Mac" while the runner answers: two cards for each
 * ready provider that gives plan limits, from the provider list.
 */
function MacMetersSkeleton({ className }: { className?: string }) {
  const cards = skeletonMeters(useMacProviders())
  if (cards === 0) return null
  return (
    <div className={cn(macGrid, className)}>
      {Array.from({ length: cards }, (_, card) => (
        <MeterSkeleton key={card} />
      ))}
    </div>
  )
}

/**
 * The inset of the label and the lines of "This Mac": the border and the
 * padding of a meter card, so their text lines up with the card text.
 */
const macInset = "px-3.75"

const macLine = cn(macInset, "text-ui leading-5 text-muted-foreground")

/**
 * Reads the limits and the provider list again when the runner of this Mac
 * comes back. A read that failed while the runner started does not retry,
 * so without this the error line would stay until the next read of the
 * interval, up to 30s later.
 */
function useReadAgainWhenRunnerReturns() {
  const client = useQueryClient()
  const state = useRunnerView().state
  const last = React.useRef(state)
  React.useEffect(() => {
    const was = last.current
    last.current = state
    if (state !== "ok" || was === "ok") return
    void client.invalidateQueries({ queryKey: planLimitsQuery.queryKey })
    void client.invalidateQueries({ queryKey: protocolProvidersQuery.queryKey })
  }, [client, state])
}

/**
 * "This Mac": each current plan window of each provider of the runner, with
 * its use and its reset time. Claude gives its windows only after its first
 * turn since the runner started, so the section may be empty.
 */
function MacLimits({ className }: { className?: string }) {
  const { limits, failed } = usePlanLimitsRead()
  const providers = useMacProviders()
  useReadAgainWhenRunnerReturns()
  const now = useMinute()
  const meters = limits === undefined ? null : limitMeters(limits, now)
  const signIn =
    meters !== null && !failed && codexSignInLine(providers, meters)
  return (
    <section
      data-panel="this-mac"
      aria-busy={meters === null || undefined}
      className={className}
    >
      <div className={cn("flex h-7 items-center", macInset)}>
        <SectionLabel>This Mac</SectionLabel>
      </div>
      {meters === null ? (
        <MacMetersSkeleton className="mt-1" />
      ) : failed ? (
        <p data-slot="limits-error" className={cn(macLine, "mt-1")}>
          The runner did not give its limits. The app asks again soon.
        </p>
      ) : meters.length === 0 ? (
        <p className={cn(macLine, "mt-1")}>
          No plan limits yet. Claude gives its limits after its first turn on
          this Mac.
        </p>
      ) : (
        <div className={cn(macGrid, "mt-1")}>
          {meters.map((meter) => (
            <section
              key={meter.key}
              data-limit={meter.key}
              className={meterBox.card}
            >
              <h4 className={meterBox.title}>{meter.title}</h4>
              <span
                className={cn(meterBox.value, meter.reached && "text-attn")}
              >
                {meter.percent}%
              </span>
              <Meter
                value={meter.percent}
                label={meter.title}
                className={meterBox.meter}
              />
              <p className={meterBox.note}>
                {meter.reached ? `Limit reached. ${meter.reset}` : meter.reset}
              </p>
            </section>
          ))}
        </div>
      )}
      {signIn && (
        <p
          data-slot="codex-sign-in"
          className={cn(macLine, meters.length > 0 ? "mt-3" : "mt-1")}
        >
          Sign in to Codex to see its limits.
        </p>
      )}
    </section>
  )
}

/**
 * The Usage route: the host screen in the browser, and "This Mac" alone in
 * the shell, which reads no hub (desktop shell spec 5.4).
 */
export function UsageRoute() {
  return readsHost ? <UsageScreen /> : <MacUsageScreen />
}

/**
 * The line above "This Mac" in the shell, which reads no hub. It sits above
 * the meters, so a change of their count does not move it.
 */
function PairHubUsage() {
  return (
    <p data-slot="pair-hub" className={macLine}>
      Pair a hub to see the runs and the spend of your agents.
    </p>
  )
}

/** Usage in the shell: the plan limits of this Mac, and no hub parts. */
function MacUsageScreen() {
  return (
    <div data-screen="usage" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Usage" />
      <WorkspaceColumn className="@container">
        <PairHubUsage />
        <MacLimits className="mt-6" />
      </WorkspaceColumn>
    </div>
  )
}

/** "This Mac" while the loader reads: the label and the meters. */
function MacSectionSkeleton({ className }: { className?: string }) {
  return (
    <div className={className}>
      <div className={cn("flex h-7 items-center", macInset)}>
        <Skeleton className="h-3 w-14" />
      </div>
      <MacMetersSkeleton className="mt-1" />
    </div>
  )
}

/** Usage in the shell while the loader reads the limits of this Mac. */
function MacUsageSkeleton() {
  return (
    <div data-screen="usage" aria-busy className="flex h-full min-h-0 flex-col">
      <PageHeader title="Usage" />
      <WorkspaceColumn className="@container">
        <PairHubUsage />
        <MacSectionSkeleton className="mt-6" />
      </WorkspaceColumn>
    </div>
  )
}

export function UsageScreen() {
  const { data: usage } = useSuspenseUsage()
  const plan = usage.budgets.filter((budget) => budget.pool === "plan")
  const api = usage.budgets.filter((budget) => budget.pool === "api")
  return (
    <div data-screen="usage" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Usage">
        <span className="text-ui text-muted-foreground num">
          Week of{" "}
          {weekFormat.format(new Date(usage.plan.agentShare.periodStart))}
        </span>
      </PageHeader>
      <WorkspaceColumn className="@container">
        <div className={meterBox.grid}>
          <PlanMeter
            usage={usage}
            name="five_hour"
            title="Plan · 5-hour window"
          />
          <PlanMeter
            usage={usage}
            name="seven_day"
            title="Plan · this week"
            extra={agentShareWords(usage)}
          />
          <ApiMeter usage={usage} />
        </div>
        <SafetyLine usage={usage} />
        <div className={breakdown}>
          <DailyRuns usage={usage} />
          <div className="flex min-w-0 flex-col gap-5">
            <SpendGroup
              title="Plan spend by agent"
              note="this week"
              budgets={plan}
            />
            <SpendGroup
              title="API spend by agent"
              note="this month"
              budgets={api}
            />
          </div>
        </div>
        {readsMacRunner && <MacLimits className="mt-7" />}
      </WorkspaceColumn>
    </div>
  )
}

/**
 * The Usage screen while the loader reads: the meters and the rows at size,
 * or in the shell the "This Mac" section alone.
 */
export function UsageSkeleton() {
  return readsHost ? <HostUsageSkeleton /> : <MacUsageSkeleton />
}

function HostUsageSkeleton() {
  return (
    <div data-screen="usage" aria-busy className="flex h-full min-h-0 flex-col">
      <PageHeader title="Usage">
        <Skeleton className="h-3.5 w-24" />
      </PageHeader>
      <WorkspaceColumn className="@container">
        <div className={meterBox.grid}>
          {[0, 1, 2].map((card) => (
            <MeterSkeleton key={card} />
          ))}
        </div>
        <div className="mt-2.5 flex h-5 items-center">
          <Skeleton className="h-3 w-96 max-w-full" />
        </div>
        <div className={breakdown}>
          <div>
            <div className="flex h-7 items-center justify-between px-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-3 w-16" />
            </div>
            <div className={chart}>
              {[56, 78, 100, 65, 112, 86, 52].map((height) => (
                <div key={height} className="flex flex-col items-center gap-1">
                  <Skeleton
                    className="h-(--bar) w-full max-w-7"
                    style={{ "--bar": `${height}px` } as React.CSSProperties}
                  />
                  <Skeleton className="h-4 w-6" />
                </div>
              ))}
            </div>
          </div>
          <div className="@container">
            <div className="flex h-7 items-center px-2">
              <Skeleton className="h-3 w-32" />
            </div>
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className={cn(spendGrid, "h-8 px-2")}>
                <Skeleton className="h-3.5 w-20" />
                <Skeleton className="h-1.5" />
                <Skeleton className="h-3.5 w-12 justify-self-end" />
                <Skeleton className="hidden h-3 w-20 justify-self-end @min-[22rem]:block" />
              </div>
            ))}
          </div>
        </div>
        {readsMacRunner && <MacSectionSkeleton className="mt-7" />}
      </WorkspaceColumn>
    </div>
  )
}
