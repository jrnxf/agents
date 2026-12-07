import { useNavigate } from "@tanstack/react-router"

import { useSuspenseUsage } from "@/api/queries"
import { resetLabel, ringOf, wholePercent } from "@/api/usage-view"
import { AT_BUDGET, formatCost } from "@/api/view"
import { Mono, PageHeader, SectionLabel, rowFocus } from "@/components/page"
import { Meter } from "@/components/run/status"
import { cn } from "@/lib/utils"

import type { ApiAgentBudget, UsageResponse } from "@platform/http/api-types"

const windowNames: Record<string, string> = {
  seven_day: "7-day",
  five_hour: "5-hour",
}

const budgetGrid =
  "grid grid-cols-[minmax(0,0.9fr)_5.5rem_minmax(0,1.4fr)_minmax(0,1.3fr)] gap-x-4"

function monthDays(usage: UsageResponse, now: Date) {
  const start = new Date(usage.api.periodStart)
  const end = new Date(usage.api.periodEnd)
  const total = Math.round((end.getTime() - start.getTime()) / 86_400_000)
  const day = Math.min(
    total,
    Math.max(1, Math.floor((now.getTime() - start.getTime()) / 86_400_000) + 1),
  )
  return {
    day,
    total,
    month: new Intl.DateTimeFormat("en-GB", {
      month: "long",
      timeZone: "UTC",
    }).format(start),
  }
}

function PlanCard({ usage }: { usage: UsageResponse }) {
  const { agentShare } = usage.plan
  const capped = agentShare.capUsd !== null && agentShare.capUsd > 0
  const ring = ringOf(usage)
  const agentPercent = ring.source === "agents" ? (ring.percent ?? 0) : 0
  return (
    <section data-panel="plan-window" className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h4 className="text-[0.8125rem] font-medium">Plan window, 7 days</h4>
        <span className="text-xs text-muted-foreground num">
          {agentShare.periodFollowsPlan
            ? `resets ${resetLabel(agentShare.periodEnd)}`
            : "the last 7 days"}
        </span>
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        {capped ? (
          <>
            <span
              data-value="agent-percent"
              className="text-3xl font-medium tracking-tight num"
            >
              {agentPercent}%
            </span>
            <span className="text-[0.8125rem] text-muted-foreground">
              of the agent cap, estimate
            </span>
          </>
        ) : (
          <>
            <span className="text-3xl font-medium tracking-tight num">
              {formatCost(agentShare.spentUsd)}
            </span>
            <span className="text-[0.8125rem] text-muted-foreground">
              spent by agents
            </span>
          </>
        )}
      </div>
      {capped && (
        <Meter
          value={agentPercent}
          label="Agents on the plan"
          className="mt-3 h-2"
        />
      )}
      <p className="mt-3 border-t pt-3 text-xs leading-5 text-muted-foreground num">
        {capped
          ? `${formatCost(agentShare.spentUsd)} of the ${formatCost(agentShare.capUsd ?? 0)} cap, at API prices. The cost is an estimate.`
          : "No agent share cap is set. Set AGENT_PLAN_USD_PER_WEEK."}
      </p>
    </section>
  )
}

function ApiCard({ usage }: { usage: UsageResponse }) {
  const { api } = usage
  // oxlint-disable-next-line react/purity -- the card shows the day of this render
  const { day, total, month } = monthDays(usage, new Date())
  const percent =
    api.monthlyCreditUsd > 0 ? (api.spentUsd / api.monthlyCreditUsd) * 100 : 0
  return (
    <section data-panel="api-credits" className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <h4 className="text-[0.8125rem] font-medium">API credits, {month}</h4>
        <span className="text-xs text-muted-foreground num">
          {day} of {total} days
        </span>
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        <span className="text-3xl font-medium tracking-tight num">
          {formatCost(api.spentUsd)}
        </span>
        <span className="text-[0.8125rem] text-muted-foreground num">
          of {formatCost(api.monthlyCreditUsd)}
        </span>
      </div>
      <Meter
        value={percent}
        label="API credits this month"
        className="mt-3 h-2"
      />
      <p className="mt-3 border-t pt-3 text-xs leading-5 text-muted-foreground num">
        New API runs hold at {formatCost(api.monthlyCreditUsd)} for the month.
      </p>
    </section>
  )
}

/** One line of the safety stop, with only the windows that have a current sample. */
function SafetyLine({ usage }: { usage: UsageResponse }) {
  const windows = usage.plan.windows.filter(
    (w) => !w.expired && w.utilization !== null,
  )
  return (
    <p
      data-panel="safety-stop"
      className="mt-3 text-xs leading-5 text-muted-foreground num"
    >
      Safety stop: no agent run starts when the whole account is at{" "}
      {wholePercent(usage.plan.ceiling)} of a window.{" "}
      {windows.length === 0
        ? "No sample of the account yet."
        : `The account is at ${windows
            .map(
              (w) =>
                `${wholePercent(w.utilization ?? 0)} of the ${windowNames[w.name] ?? w.name.replaceAll("_", "-")} window`,
            )
            .join(" and ")}.`}
    </p>
  )
}

function budgetLine(b: ApiAgentBudget) {
  return `${formatCost(b.limitUsd)} each ${b.period}`
}

export function UsageScreen() {
  const navigate = useNavigate()
  const { data: usage } = useSuspenseUsage()
  const { agentShare } = usage.plan
  const capped = agentShare.capUsd !== null
  return (
    <div data-screen="usage" className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Usage"
        sub={`Agents ${formatCost(agentShare.spentUsd)}${capped ? ` of ${formatCost(agentShare.capUsd ?? 0)}` : ""} · API ${formatCost(usage.api.spentUsd)} of ${formatCost(usage.api.monthlyCreditUsd)}`}
      />
      <div className="@container/usage min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        <div className="grid items-start gap-3 @2xl/usage:grid-cols-2">
          <PlanCard usage={usage} />
          <ApiCard usage={usage} />
        </div>
        <SafetyLine usage={usage} />

        <SectionLabel className="mt-7">Budget for each agent</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border">
          <div
            className={cn(
              budgetGrid,
              "border-b bg-subtle px-3.5 py-1.5 text-xs font-medium text-muted-foreground",
            )}
          >
            <span>Agent</span>
            <span>Pays with</span>
            <span>Used of budget</span>
            <span className="hidden @2xl/usage:block">At the budget</span>
          </div>
          <div className="divide-y">
            {usage.budgets.map((b) => (
              <button
                key={b.agentId}
                type="button"
                data-budget={b.agentId}
                onClick={() =>
                  void navigate({
                    to: "/agents/$agentId",
                    params: { agentId: b.agentId },
                  })
                }
                className={cn(
                  budgetGrid,
                  "w-full items-center px-3.5 py-2.5 text-left text-[0.8125rem] leading-5",
                  rowFocus,
                )}
              >
                <Mono>{b.agentId}</Mono>
                <span className="text-muted-foreground">
                  {b.pool === "plan" ? "Plan limits" : "API credits"}
                </span>
                <span className="min-w-0">
                  <span className="flex flex-wrap justify-between gap-x-2 text-xs num">
                    <span className="text-foreground">
                      {formatCost(b.spentUsd)}
                    </span>
                    <span className="text-muted-foreground">
                      of {budgetLine(b)}
                    </span>
                  </span>
                  <Meter
                    label={`Budget of ${b.agentId}`}
                    value={b.limitUsd > 0 ? (b.spentUsd / b.limitUsd) * 100 : 0}
                    className="mt-1"
                  />
                </span>
                <span className="hidden text-xs leading-[1.125rem] text-muted-foreground @2xl/usage:block">
                  {AT_BUDGET[b.atBudget]}
                </span>
              </button>
            ))}
          </div>
        </div>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">
          Budgets are set in each agent file. The costs are estimates.
        </p>
      </div>
    </div>
  )
}
