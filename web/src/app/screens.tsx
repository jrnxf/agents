import * as React from "react"
import { useNavigate } from "@tanstack/react-router"
import type { ApiLiveRun, ApiRun } from "@platform/http/api-types"
import {
  ArrowRightIcon,
  CheckIcon,
  FileCode2Icon,
  HandIcon,
  KeyRoundIcon,
  PlayIcon,
  PlugIcon,
  PlusIcon,
  ShieldCheckIcon,
  WalletIcon,
  ZapIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { stripOf, type Agent, type Run } from "@/lib/data"
import { ApiRequestError } from "@/api/client"
import {
  useAgent,
  useAgentRuns,
  useAgents,
  useRecentRuns,
  useStartRun,
} from "@/api/queries"
import { averageCost, runStatusOf, toViewAgent, toViewRun } from "@/api/view"
import { useNow } from "@/hooks/use-now"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Kbd } from "@/components/ui/kbd"
import { Label } from "@/components/ui/label"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import {
  Meter,
  RunStrip,
  StatusIcon,
  StatusText,
  TriggerIcon,
} from "@/components/run/status"
import { RunsArea } from "./runs-area"
import { useLive } from "./live-runs"
import { useStartDialog } from "./start-dialog-state"

/* ------------------------------------------------------------------
   Small shared pieces
------------------------------------------------------------------ */

export function SectionLabel({
  children,
  count,
  className,
}: {
  children: React.ReactNode
  count?: number
  className?: string
}) {
  return (
    <h4
      className={cn(
        "flex items-center gap-2 text-xs leading-5 font-medium text-muted-foreground",
        className
      )}
    >
      {children}
      {count !== undefined && (
        <span className="text-muted-foreground/70 num">{count}</span>
      )}
    </h4>
  )
}

function Mono({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        "font-mono text-[0.8125rem] font-medium text-foreground",
        className
      )}
    >
      {children}
    </span>
  )
}

const rowFocus =
  "outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"

function PageHeader({
  title,
  sub,
  children,
}: {
  title: React.ReactNode
  sub?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-3 border-b px-6">
      <div className="flex min-w-0 items-baseline gap-3">
        <h3 className="shrink-0 text-[0.9375rem] font-medium tracking-[-0.005em]">
          {title}
        </h3>
        {sub && (
          <span className="truncate text-[0.8125rem] text-muted-foreground num">
            {sub}
          </span>
        )}
      </div>
      <div className="ml-auto flex items-center gap-2">{children}</div>
    </header>
  )
}

export function StartButton({
  agent,
  size = "sm",
}: {
  agent?: string
  size?: "sm" | "default"
}) {
  const { openFor } = useStartDialog()
  return (
    <Button size={size} onClick={() => openFor(agent)}>
      <PlusIcon />
      Start a run
    </Button>
  )
}

function elapsedOf(startedAt: string | null, nowMs: number) {
  if (!startedAt) return 0
  return Math.max(0, Math.round((nowMs - Date.parse(startedAt)) / 1000))
}

function liveWord(run: ApiLiveRun, nowMs: number) {
  if (run.state === "waiting") return "Waiting"
  if (run.state === "running") {
    const s = elapsedOf(run.startedAt, nowMs)
    return `Running ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
  }
  return undefined
}

/* ------------------------------------------------------------------
   Home
------------------------------------------------------------------ */

function NowRow({ run, agent }: { run: ApiLiveRun; agent?: Agent }) {
  const navigate = useNavigate()
  const now = useNow()
  const status = runStatusOf(run.state)
  return (
    <button
      type="button"
      data-run={run.id}
      onClick={() =>
        void navigate({ to: "/runs/$runId", params: { runId: run.id } })
      }
      className={cn(
        "grid w-full grid-cols-[1rem_minmax(0,1fr)_auto_auto] items-center gap-x-3 px-3.5 py-3 text-left",
        rowFocus
      )}
    >
      <StatusIcon status={status} />
      <span className="min-w-0">
        <span className="flex items-baseline gap-2">
          <Mono>{run.agentId}</Mono>
          <span className="text-xs text-muted-foreground num">
            run #{run.number}
          </span>
        </span>
        <span className="mt-0.5 block truncate text-[0.8125rem] leading-5 text-muted-foreground">
          {run.title}
        </span>
      </span>
      <span className="text-right">
        <StatusText
          status={status}
          className="justify-end [&>*:first-child]:hidden"
        >
          {liveWord(run, now)}
        </StatusText>
        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground num">
          {/* The live frame has no cost. T32/T33: replace with the API */}
          {run.step !== null ? `step ${run.step}` : "starting"}
          {agent
            ? `, ${agent.pool === "plan" ? "plan limits" : "API credits"}`
            : ""}
        </span>
      </span>
      <span
        className={cn(
          "inline-flex h-7 w-[4.25rem] items-center justify-center rounded-md border text-[0.8rem] font-medium",
          run.state === "waiting"
            ? "border-transparent bg-primary text-primary-foreground"
            : "bg-background"
        )}
      >
        {run.state === "waiting" ? "Review" : "Open"}
      </span>
    </button>
  )
}

export function RecentRow({
  run,
  showAgent = true,
}: {
  run: Run
  showAgent?: boolean
}) {
  const navigate = useNavigate()
  return (
    <button
      type="button"
      data-run={run.id}
      onClick={() =>
        void navigate({ to: "/runs/$runId", params: { runId: run.id } })
      }
      className={cn(
        "grid w-full grid-cols-[4.5rem_6.5rem_minmax(0,11rem)_minmax(0,1fr)_4.5rem_3.5rem] items-center gap-x-3 px-3.5 py-2 text-left text-[0.8125rem] leading-5",
        rowFocus
      )}
    >
      <span className="text-muted-foreground num">{run.started}</span>
      <StatusText status={run.status} />
      <span className="truncate">
        {showAgent && <Mono>{run.agent}</Mono>}{" "}
        <span className="text-xs text-muted-foreground num">#{run.n}</span>
      </span>
      <span className="truncate text-muted-foreground">{run.summary}</span>
      <span className="text-right text-muted-foreground num">{run.dur}</span>
      <span className="text-right text-muted-foreground num">{run.cost}</span>
    </button>
  )
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]

/** The clock line of the home header, in the zone of the browser. */
function nowLabel(d: Date) {
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${hh}:${mm}`
}

/** One screen state for a query that has not answered with data yet. */
function QueryState({
  loading,
  error,
  what,
}: {
  loading: boolean
  error: Error | null
  what: string
}) {
  if (loading) {
    return (
      <p className="px-6 py-5 text-[0.8125rem] text-muted-foreground">
        Loading {what}.
      </p>
    )
  }
  return (
    <p role="alert" className="px-6 py-5 text-[0.8125rem] text-destructive">
      {error instanceof ApiRequestError && error.code === "not_found"
        ? `No ${what} found.`
        : `The service did not give ${what}. ${error?.message ?? ""}`}
    </p>
  )
}

export function HomeScreen() {
  const navigate = useNavigate()
  const now = useNow()
  const agentsQuery = useAgents()
  const apiAgents = agentsQuery.data
  const agents = React.useMemo(
    () => (apiAgents ?? []).map(toViewAgent),
    [apiAgents]
  )
  const live = useLive()
  const recentQueries = useRecentRuns(agents.map((a) => a.id))
  const runsByAgent = new Map<string, ApiRun[]>(
    agents.map((a, i) => [a.id, recentQueries[i]?.data?.runs ?? []])
  )
  const finished = [...runsByAgent.values()]
    .flat()
    .filter((r) => ["succeeded", "failed", "cancelled"].includes(r.state))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 5)
    .map((r) => toViewRun(r))
  const liveNow = live
  const liveOf = (id: string) =>
    live.find((r) => r.agentId === id && r.state === "running")
  if (agentsQuery.data === undefined) {
    return (
      <div data-screen="home" className="flex h-full min-h-0 flex-col">
        <PageHeader title="Home" />
        <QueryState
          loading={agentsQuery.isPending}
          error={agentsQuery.error}
          what="the agents"
        />
      </div>
    )
  }
  return (
    <div
      data-screen="home"

      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="Home" sub={nowLabel(new Date(now))}>
        <StartButton />
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        <SectionLabel count={liveNow.length}>Now</SectionLabel>
        <div className="mt-2 divide-y overflow-hidden rounded-xl border">
          {liveNow.length === 0 && (
            <div className="px-3.5 py-5 text-[0.8125rem] text-muted-foreground">
              No run is live and no run waits for you.
            </div>
          )}
          {liveNow.map((r) => (
            <NowRow
              key={r.id}
              run={r}
              agent={agents.find((a) => a.id === r.agentId)}
            />
          ))}
        </div>

        <SectionLabel className="mt-7" count={agents.length}>
          Agents
        </SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border">
          <div className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)_4.5rem] gap-x-4 border-b bg-subtle px-3.5 py-1.5 text-xs font-medium text-muted-foreground">
            <span>Agent</span>
            <span>Trigger</span>
            <span>Next run</span>
            <span>Recent runs</span>
            <span className="text-right">Avg cost</span>
          </div>
          <div className="divide-y">
            {agents.map((a) => (
              <button
                key={a.id}
                type="button"
                data-agent={a.id}
                onClick={() =>
                  void navigate({
                    to: "/agents/$agentId",
                    params: { agentId: a.id },
                  })
                }
                className={cn(
                  "grid w-full grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)_4.5rem] items-center gap-x-4 px-3.5 py-2.5 text-left text-[0.8125rem] leading-5",
                  rowFocus
                )}
              >
                <span className={cn("min-w-0", !a.setup && "opacity-60")}>
                  <Mono>{a.id}</Mono>
                  <span className="block truncate text-xs text-muted-foreground">
                    {a.setup
                      ? `${a.model} on ${a.pool === "plan" ? "plan limits" : "API credits"}`
                      : a.blurb}
                  </span>
                </span>
                {a.setup ? (
                  <>
                    <span className="flex items-center gap-1.5 truncate">
                      <TriggerIcon kind={a.trigger.kind} />
                      {a.trigger.label}
                    </span>
                    <span className="min-w-0">
                      {/* T21/T39: replace with the API. The next run is not known. */}
                      {liveOf(a.id) ? (
                        <StatusText status="running">Running now</StatusText>
                      ) : (
                        <span className="block truncate">{a.next}</span>
                      )}
                      <span className="block truncate text-xs text-muted-foreground num">
                        {liveOf(a.id)
                          ? `run #${liveOf(a.id)?.number}`
                          : a.nextSub}
                      </span>
                    </span>
                    <span className="min-w-0">
                      <RunStrip
                        states={stripOf(
                          a.id,
                          (runsByAgent.get(a.id) ?? []).map((r) => toViewRun(r))
                        )}
                      />
                      <span className="block truncate text-xs text-muted-foreground num">
                        {a.stripNote}
                      </span>
                    </span>
                    <span className="text-right num">
                      {averageCost(runsByAgent.get(a.id) ?? [])}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-muted-foreground">
                      Not set up yet
                    </span>
                    <span className="text-muted-foreground">None</span>
                    <span className="text-muted-foreground">No runs</span>
                    <span className="text-right text-xs font-medium underline underline-offset-3">
                      Set up
                    </span>
                  </>
                )}
              </button>
            ))}
          </div>
        </div>

        <SectionLabel className="mt-7">Recent</SectionLabel>
        <div className="mt-2 divide-y overflow-hidden rounded-xl border">
          {/* T21/T39: replace with the API. No upcoming slot is known yet. */}
          {finished.map((r) => (
            <RecentRow key={r.id} run={r} />
          ))}
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------
   One agent
------------------------------------------------------------------ */

function Panel({
  icon,
  title,
  aside,
  children,
  className,
  id,
}: {
  icon: React.ReactNode
  title: string
  aside?: React.ReactNode
  children: React.ReactNode
  className?: string
  id?: string
}) {
  return (
    <section
      data-panel={id}
      className={cn("overflow-hidden rounded-xl border bg-card", className)}
    >
      <header className="flex h-9 items-center gap-2 border-b bg-subtle px-3.5 text-xs font-medium">
        <span className="text-muted-foreground [&_svg]:size-3.5">{icon}</span>
        {title}
        {aside && (
          <span className="ml-auto font-normal text-muted-foreground num">
            {aside}
          </span>
        )}
      </header>
      {children}
    </section>
  )
}

function RuleBadge({ rule }: { rule: "auto" | "ask" }) {
  return rule === "ask" ? (
    <span className="inline-flex h-5 items-center gap-1 rounded-full bg-attn-soft px-2 text-[0.6875rem] font-medium whitespace-nowrap text-attn">
      <HandIcon className="size-3" />
      Asks first
    </span>
  ) : (
    <span className="inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[0.6875rem] font-medium whitespace-nowrap text-muted-foreground">
      <CheckIcon className="size-3" />
      Runs alone
    </span>
  )
}

/** Trigger, approval policy, model auth and tools. Full-width cards. */
export function SettingsPanels({
  agent,
  className,
}: {
  agent: Agent
  className?: string
}) {
  const asks = agent.policy.filter((p) => p.rule === "ask").length
  return (
    <div className={cn("grid gap-3", className)}>
      <Panel
        id="trigger"
        icon={<ZapIcon />}
        title="Trigger and schedule"
        aside={agent.trigger.kind}
      >
        <div className="px-3.5 py-3 text-[0.8125rem] leading-5">
          <div className="flex items-center gap-1.5 font-medium">
            <TriggerIcon kind={agent.trigger.kind} />
            {agent.trigger.label}
          </div>
          <p className="mt-1 text-muted-foreground">{agent.trigger.detail}</p>
          <dl className="mt-2.5 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-y-1 border-t pt-2.5 text-muted-foreground">
            <dt>Next run</dt>
            <dd className="text-foreground">
              {agent.next}{" "}
              <span className="text-muted-foreground num">
                {agent.nextSub && `· ${agent.nextSub}`}
              </span>
            </dd>
            <dt>Typical run</dt>
            <dd className="text-foreground num">{agent.avgDur}</dd>
          </dl>
        </div>
      </Panel>

      <Panel
        id="policy"
        icon={<ShieldCheckIcon />}
        title="Approval policy"
        aside={
          asks === 0
            ? "never asks"
            : `${asks} of ${agent.policy.length} tools ask`
        }
      >
        <ul className="divide-y text-[0.8125rem] leading-5">
          {agent.policy.map((p) => (
            <li key={p.tool} className="flex items-center gap-3 px-3.5 py-1.5">
              <span className="min-w-0 flex-1 truncate">
                <Mono>{p.tool}</Mono>
                <span className="ml-2.5 text-xs text-muted-foreground">
                  {p.note}
                </span>
              </span>
              <RuleBadge rule={p.rule} />
            </li>
          ))}
        </ul>
        {asks > 0 && (
          <p className="border-t px-3.5 py-2 text-xs leading-5 text-muted-foreground">
            A run that asks can wait for hours. It keeps its state and uses no
            tokens while it waits.
          </p>
        )}
      </Panel>

      <Panel
        id="auth"
        icon={<WalletIcon />}
        title="Model and budget"
        aside={agent.pool === "plan" ? "plan limits" : "API credits"}
      >
        <div className="px-3.5 py-3 text-[0.8125rem] leading-5">
          <div className="font-medium">
            {agent.model} on{" "}
            {agent.pool === "plan"
              ? "Claude Max plan limits"
              : "monthly API credits"}
          </div>
          <div className="mt-2.5 flex items-center justify-between text-muted-foreground">
            <span>{agent.used}</span>
            <span className="num">budget: {agent.budget}</span>
          </div>
          <Meter value={agent.usedPct} className="mt-1.5" />
          <p className="mt-2.5 border-t pt-2.5 text-xs leading-5 text-muted-foreground">
            At the budget:{" "}
            {agent.atLimit.charAt(0).toLowerCase() + agent.atLimit.slice(1)}
          </p>
        </div>
      </Panel>

      <Panel
        id="tools"
        icon={<PlugIcon />}
        title="Tools and MCP servers"
        aside={`${agent.mcp.length} servers`}
      >
        <ul className="divide-y text-[0.8125rem] leading-5">
          {agent.mcp.map((m) => (
            <li key={m.name} className="flex items-center gap-3 px-3.5 py-1.5">
              <span
                className="size-1.5 shrink-0 rounded-full bg-foreground/40"
                title="Connected"
              />
              <Mono>{m.name}</Mono>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {m.note}
              </span>
              <span className="text-xs text-muted-foreground num">
                {m.tools} {m.tools === 1 ? "tool" : "tools"}
              </span>
            </li>
          ))}
          <li className="flex items-center gap-3 px-3.5 py-1.5">
            <span className="size-1.5 shrink-0 rounded-full bg-foreground/40" />
            <Mono>built in</Mono>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              key-value store, fetch
            </span>
          </li>
        </ul>
      </Panel>
    </div>
  )
}

export function StorePanel({ agent }: { agent: Agent }) {
  return (
    <Panel
      id="store"
      icon={<KeyRoundIcon />}
      title="Key-value store"
      aside={`${agent.kv.length} keys`}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] gap-x-4 border-b px-3.5 py-1.5 text-xs text-muted-foreground">
        <span>Key</span>
        <span>Value</span>
        <span className="text-right">Updated</span>
      </div>
      <ul className="divide-y text-[0.8125rem] leading-5">
        {agent.kv.map((k) => (
          <li
            key={k.key}
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] items-center gap-x-4 px-3.5 py-1.5"
          >
            <span className="truncate font-mono text-xs text-foreground">
              {k.key}
            </span>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {k.value}
            </span>
            <span className="text-right text-xs text-muted-foreground num">
              {k.updated}
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

export function NotSetUp({ agent }: { agent: Agent }) {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileCode2Icon />
        </EmptyMedia>
        <EmptyTitle>
          <span className="font-mono">{agent.id}</span> is not set up yet
        </EmptyTitle>
        <EmptyDescription>
          {agent.blurb}. Define it in{" "}
          <span className="font-mono text-foreground">{agent.file}</span>. It
          shows here after the next deploy.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <span className="text-xs text-muted-foreground">
          It is fourth in the build order.
        </span>
      </EmptyContent>
    </Empty>
  )
}

export function AgentHeaderBits({ agent }: { agent: Agent }) {
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <FileCode2Icon className="size-3.5 shrink-0" />
      <span className="truncate font-mono">{agent.file}</span>
    </span>
  )
}

/** The agent page: a header, then three tabs. Runs is the feed. */
export function AgentScreen({ agentId }: { agentId: string }) {
  const navigate = useNavigate()
  const entry = useAgent(agentId)
  const feed = useAgentRuns(agentId)
  const [tab, setTab] = React.useState("runs")
  const agent = React.useMemo(
    () => (entry.data ? toViewAgent(entry.data) : undefined),
    [entry.data]
  )
  const pages = feed.data?.pages
  const runs = React.useMemo(
    () => (pages ?? []).flatMap((page) => page.runs).map((r) => toViewRun(r)),
    [pages]
  )
  if (!agent) {
    return (
      <div data-screen="agent" className="flex h-full min-h-0 flex-col">
        <PageHeader
          title={<span className="font-mono text-sm">{agentId}</span>}
        />
        <QueryState
          loading={entry.isPending}
          error={entry.error}
          what="this agent"
        />
      </div>
    )
  }
  const open = (r: Run) =>
    void navigate({ to: "/runs/$runId", params: { runId: r.id } })
  // T18: retry belongs to the run view. Until then a retry opens the run.
  const retry = open
  const header = (
    <PageHeader
      title={<span className="font-mono text-sm">{agent.id}</span>}
      sub={agent.blurb}
    >
      <AgentHeaderBits agent={agent} />
      {agent.setup && <StartButton agent={agent.id} />}
    </PageHeader>
  )
  if (!agent.setup) {
    return (
      <div data-screen="agent" className="flex h-full min-h-0 flex-col">
        {header}
        <NotSetUp agent={agent} />
      </div>
    )
  }
  const trigger =
    "flex-none px-0.5 text-[0.8125rem] group-data-horizontal/tabs:after:-bottom-0.5!"
  return (
    <div
      data-screen="agent"
      data-layout="tabs"
      className="flex h-full min-h-0 flex-col"
    >
      {header}
      <Tabs
        value={tab}
        onValueChange={(v) => setTab(String(v))}
        className="min-h-0 flex-1 gap-0"
      >
        <div className="shrink-0 border-b px-6 pt-1">
          <TabsList variant="line" className="h-9 gap-4 p-0">
            <TabsTrigger value="runs" className={trigger}>
              Runs
              <span className="text-xs font-normal text-muted-foreground num">
                {runs.length}
                {feed.hasNextPage ? "+" : ""}
              </span>
            </TabsTrigger>
            <TabsTrigger value="settings" className={trigger}>
              Settings
            </TabsTrigger>
            <TabsTrigger value="store" className={trigger}>
              Store
              <span className="text-xs font-normal text-muted-foreground num">
                {agent.kv.length}
              </span>
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="runs" className="min-h-0 px-6 pt-4 pb-5">
          <RunsArea
            agent={agent}
            runs={runs}
            onOpen={open}
            onRetry={retry}
            footer={
              feed.hasNextPage ? (
                <div className="relative z-10 flex justify-center pt-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={feed.isFetchingNextPage}
                    onClick={() => void feed.fetchNextPage()}
                  >
                    {feed.isFetchingNextPage
                      ? "Loading older runs"
                      : "Load older runs"}
                  </Button>
                </div>
              ) : undefined
            }
          />
        </TabsContent>
        <TabsContent
          value="settings"
          data-slot="agent-scroll"
          className="min-h-0 overflow-y-auto px-6 pt-4 pb-8"
        >
          <SettingsPanels agent={agent} />
        </TabsContent>
        <TabsContent
          value="store"
          className="min-h-0 overflow-y-auto px-6 pt-4 pb-8"
        >
          <StorePanel agent={agent} />
          <p className="mt-3 text-xs leading-5 text-muted-foreground">
            The agent reads and writes these keys with{" "}
            <span className="font-mono">kv.get</span> and{" "}
            <span className="font-mono">kv.set</span>. The values stay between
            runs.
          </p>
        </TabsContent>
      </Tabs>
    </div>
  )
}

/* ------------------------------------------------------------------
   Usage
------------------------------------------------------------------ */

export function UsageScreen({ bare }: { bare?: boolean }) {
  const navigate = useNavigate()
  const agentsQuery = useAgents()
  const apiAgents = agentsQuery.data
  const agents = React.useMemo(
    () => (apiAgents ?? []).map(toViewAgent),
    [apiAgents]
  )
  const live = agents.filter((a) => a.setup)
  return (
    <div data-screen="usage" className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Usage"
        sub={bare ? undefined : "Plan limits and API credits"}
      />
      <div className="@container/usage min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        {/* T34: replace with the API. The two cards below show invented numbers. */}
        <div className="grid gap-3 @2xl/usage:grid-cols-2">
          <section
            data-panel="plan-window"
            className="rounded-xl border bg-card p-4"
          >
            <div className="flex items-baseline justify-between">
              <h4 className="text-[0.8125rem] font-medium">Plan window</h4>
              <span className="text-xs text-muted-foreground num">
                resets at 17:40, in 3h 18m
              </span>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-medium tracking-tight num">
                18%
              </span>
              <span className="text-[0.8125rem] text-muted-foreground">
                in use by agents
              </span>
            </div>
            <Meter value={18} cap={50} className="mt-3 h-2" />
            <div className="mt-1.5 flex justify-between text-xs text-muted-foreground num">
              <span>0%</span>
              <span className="ml-[calc(50%-3.5rem)]">agent budget 50%</span>
              <span>100%</span>
            </div>
            <p className="mt-3 border-t pt-3 text-xs leading-5 text-muted-foreground">
              Agents can use up to 50% of each 5-hour window. The other half
              stays free for your interactive work.
            </p>
          </section>

          <section
            data-panel="api-credits"
            className="rounded-xl border bg-card p-4"
          >
            <div className="flex items-baseline justify-between">
              <h4 className="text-[0.8125rem] font-medium">
                API credits, November
              </h4>
              <span className="text-xs text-muted-foreground num">
                27 of 30 days
              </span>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-medium tracking-tight num">
                $6.42
              </span>
              <span className="text-[0.8125rem] text-muted-foreground num">
                of $100.00
              </span>
            </div>
            <Meter value={6.42} className="mt-3 h-2" />
            <div className="mt-1.5 flex justify-between text-xs text-muted-foreground num">
              <span>$0</span>
              <span>$100</span>
            </div>
            <p className="mt-3 border-t pt-3 text-xs leading-5 text-muted-foreground num">
              At the rate of this month, November ends at $7.13. That is $0.24
              for each day.
            </p>
          </section>
        </div>

        <SectionLabel className="mt-7">Budget for each agent</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border">
          <div className="grid grid-cols-[minmax(0,0.9fr)_5.5rem_minmax(0,1.4fr)_minmax(0,1.3fr)] gap-x-4 border-b bg-subtle px-3.5 py-1.5 text-xs font-medium text-muted-foreground">
            <span>Agent</span>
            <span>Pays with</span>
            <span>Used of budget</span>
            <span className="hidden @2xl/usage:block">At the budget</span>
          </div>
          <div className="divide-y">
            {agents.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() =>
                  void navigate({
                    to: "/agents/$agentId",
                    params: { agentId: a.id },
                  })
                }
                className={cn(
                  "grid w-full grid-cols-[minmax(0,0.9fr)_5.5rem_minmax(0,1.4fr)_minmax(0,1.3fr)] items-center gap-x-4 px-3.5 py-2.5 text-left text-[0.8125rem] leading-5",
                  rowFocus,
                  !a.setup && "text-muted-foreground"
                )}
              >
                <Mono className={a.setup ? undefined : "text-muted-foreground"}>
                  {a.id}
                </Mono>
                <span className="text-muted-foreground">
                  {a.pool === "plan" ? "Plan limits" : "API credits"}
                </span>
                <span className="min-w-0">
                  {a.setup ? (
                    <>
                      <span className="flex flex-wrap justify-between gap-x-2 text-xs num">
                        <span className="text-foreground">{a.used}</span>
                        <span className="text-muted-foreground">
                          of {a.budget}
                        </span>
                      </span>
                      <Meter value={a.usedPct} className="mt-1" />
                    </>
                  ) : (
                    "Not set up yet"
                  )}
                </span>
                <span className="hidden text-xs leading-[1.125rem] text-muted-foreground @2xl/usage:block">
                  {a.atLimit}
                </span>
              </button>
            ))}
          </div>
        </div>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">
          {live.length} agents are set up. Budgets are set in each agent file.
        </p>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------
   Start a run by hand
------------------------------------------------------------------ */

export function StartDialog() {
  const navigate = useNavigate()
  const { state, close } = useStartDialog()
  const agentsQuery = useAgents()
  const apiAgents = agentsQuery.data
  const agents = React.useMemo(
    () => (apiAgents ?? []).map(toViewAgent),
    [apiAgents]
  )
  const start = useStartRun()
  const firstSetUp = agents.find((a) => a.setup)?.id ?? ""
  const [agentId, setAgentId] = React.useState(state.agent ?? firstSetUp)
  const [input, setInput] = React.useState("")
  // Reset the form when the dialog opens, or its agent changes while open.
  const openFor = state.open ? (state.agent ?? firstSetUp) : null
  const [seenOpenFor, setSeenOpenFor] = React.useState(openFor)
  if (seenOpenFor !== openFor) {
    setSeenOpenFor(openFor)
    if (openFor !== null) {
      setAgentId(openFor)
      setInput("")
      start.reset()
    }
  }
  const agent =
    agents.find((a) => a.id === agentId) ?? agents.find((a) => a.setup)
  const inputRef = React.useRef<HTMLTextAreaElement>(null)
  if (!agent) return null
  const ok = !agent.input.required || input.trim() !== ""
  const submit = () => {
    if (!ok || start.isPending) return
    const text = input.trim()
    start.mutate(
      { agentId: agent.id, ...(text ? { input: text } : {}) },
      {
        onSuccess: ({ run }) => {
          close()
          void navigate({ to: "/runs/$runId", params: { runId: run.id } })
        },
      }
    )
  }
  return (
    <Dialog
      open={state.open}
      onOpenChange={(open) => !open && close()}
      modal="trap-focus"
    >
      <DialogContent
        initialFocus={inputRef}
        className="gap-0 p-0 sm:max-w-md"
        data-slot="start-dialog"
      >
        <DialogHeader className="px-5 pt-5 pb-4">
          <DialogTitle>Start a run</DialogTitle>
          <DialogDescription>
            Pick an agent and give it its input. The run starts at once.
          </DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <div className="flex flex-col gap-4 px-5 pb-5">
            <div role="radiogroup" aria-label="Agent" className="grid gap-1.5">
              {agents.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="radio"
                  aria-checked={a.id === agent.id}
                  disabled={!a.setup}
                  onClick={() => setAgentId(a.id)}
                  className={cn(
                    "flex items-center gap-3 rounded-lg border px-3 py-2 text-left text-[0.8125rem] leading-5 transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
                    a.id === agent.id
                      ? "border-foreground/40 bg-selected"
                      : "hover:bg-muted/60"
                  )}
                >
                  <span
                    className={cn(
                      "flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                      a.id === agent.id
                        ? "border-primary bg-primary"
                        : "border-foreground/30"
                    )}
                  >
                    {a.id === agent.id && (
                      <span className="size-1.5 rounded-full bg-primary-foreground" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <Mono>{a.id}</Mono>
                    <span className="block truncate text-xs text-muted-foreground">
                      {a.setup ? a.blurb : "Not set up yet"}
                    </span>
                  </span>
                  {a.setup && (
                    <span className="text-right text-xs text-muted-foreground num">
                      {a.pool === "plan" ? "Plan limits" : "API credits"}
                      <span className="block">{a.model}</span>
                    </span>
                  )}
                </button>
              ))}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="start-input" className="text-[0.8125rem]">
                {agent.input.label}
                {!agent.input.required && (
                  <span className="font-normal text-muted-foreground">
                    optional
                  </span>
                )}
              </Label>
              <Textarea
                id="start-input"
                ref={inputRef}
                rows={3}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault()
                    submit()
                  }
                }}
                placeholder={agent.input.placeholder}
                className="min-h-20 resize-none text-sm"
              />
              {agent.input.example && (
                <button
                  type="button"
                  onClick={() => setInput(agent.input.example)}
                  className="justify-self-start rounded-sm text-left text-xs text-muted-foreground underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  Use an example
                </button>
              )}
            </div>
            <div className="rounded-lg bg-muted/60 px-3 py-2 text-xs leading-5 text-muted-foreground num">
              {/* T23: replace with the API. The usage numbers are not known. */}
              {agent.pool === "plan"
                ? `Pays with plan limits. Budget: ${agent.budget}.`
                : `Pays with API credits. Budget: ${agent.budget}.`}
            </div>
            {start.error && (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {start.error.message}
              </p>
            )}
          </div>
          <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t bg-subtle px-5 py-3">
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!ok || start.isPending}>
              <PlayIcon />
              Start run
              <Kbd className="ml-1 bg-primary-foreground/15 text-primary-foreground">
                ⌘↵
              </Kbd>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function OpenArrow() {
  return <ArrowRightIcon className="size-3.5" />
}
