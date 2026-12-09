import { formatDuration } from "@jrnxf/agents/chat/client"
import { Link } from "@tanstack/react-router"
import { Suspense } from "react"

import {
  homeAgentRow,
  newestRuns,
  nowLabel,
  nowListOrder,
  upcomingRows,
  type HomeAgentRow,
  type UpcomingRow,
} from "@/api/home-view"
import {
  useSuspenseAgents,
  useSuspenseAgentsFolder,
  useSuspenseRecentRuns,
  useSuspenseSchedule,
} from "@/api/queries"
import { runStatusOf, type Run } from "@/api/view"
import { useLive } from "@/app/live-runs"
import { TicketsSkeleton } from "@/app/skeletons"
import { Mono, PageHeader, SectionLabel, rowFocus } from "@/components/page"
import {
  RunStrip,
  StatusIcon,
  StatusText,
  TriggerIcon,
} from "@/components/run/status"
import { TicketsBoundary, TicketsSection } from "@/components/tickets-card"
import { useHashTarget } from "@/hooks/use-hash-target"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type { ApiAgentEntry, ApiLiveRun } from "@platform/http/api-types"

/** The columns of the Agents table. The skeleton uses the same ones. */
export const agentGrid =
  "grid grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)_4.5rem] items-center gap-x-4"

/** The columns of the "Upcoming and recent" list. */
export const recentGrid =
  "grid grid-cols-[4.5rem_6.5rem_minmax(0,11rem)_minmax(0,1fr)_4.5rem_3.5rem] items-center gap-x-3"

function liveWord(run: ApiLiveRun, nowMs: number) {
  if (run.state === "waiting") return "Waiting"
  if (run.state === "queued") return "Queued"
  const started = run.startedAt ? Date.parse(run.startedAt) : nowMs
  return `Running ${formatDuration((nowMs - started) / 1000)}`
}

function NowRow({
  run,
  agent,
  now,
}: {
  run: ApiLiveRun
  agent: ApiAgentEntry | undefined
  now: number
}) {
  const status = runStatusOf(run.state)
  const pool =
    agent?.kind === "agent"
      ? agent.pool === "plan"
        ? "plan limits"
        : "API credits"
      : ""
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: run.chain }}
      data-run={run.id}
      data-state={run.state}
      className={cn(
        "grid w-full grid-cols-[1rem_minmax(0,1fr)_auto_auto] items-center gap-x-3 px-3.5 py-3 text-left",
        rowFocus,
      )}
    >
      <StatusIcon status={status} />
      <span className="min-w-0">
        <span className="flex items-baseline gap-2">
          <Mono className="truncate">{run.agentId}</Mono>
          <span className="shrink-0 text-xs text-muted-foreground num">
            run #{run.number}
            {run.threadRuns > 1 && ` · ${run.threadRuns} runs`}
          </span>
        </span>
        {/* The title of the thread: a follow-up has the message as its own. */}
        <span className="mt-0.5 block truncate text-[0.8125rem] leading-5 text-muted-foreground">
          {run.threadTitle}
        </span>
      </span>
      <span className="min-w-28 text-right">
        <StatusText
          status={status}
          className="justify-end [&>*:first-child]:hidden"
        >
          {liveWord(run, now)}
        </StatusText>
        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground num">
          {[run.step !== null ? `step ${run.step}` : "starting", pool]
            .filter(Boolean)
            .join(", ")}
        </span>
      </span>
      <span
        className={cn(
          "inline-flex h-7 w-[4.25rem] items-center justify-center rounded-md border text-[0.8rem] font-medium",
          run.state === "waiting"
            ? "border-transparent bg-primary text-primary-foreground"
            : "bg-background",
        )}
      >
        {run.state === "waiting" ? "Review" : "Open"}
      </span>
    </Link>
  )
}

function AgentRow({ row }: { row: HomeAgentRow }) {
  return (
    <Link
      to="/agents/$agentId"
      params={{ agentId: row.id }}
      data-agent={row.id}
      className={cn(
        agentGrid,
        "w-full px-3.5 py-2.5 text-left text-[0.8125rem] leading-5",
        rowFocus,
      )}
    >
      {/* An agent that is not set up shows in the muted color, as in the
          sidebar. Opacity on muted text gives too little contrast. */}
      <span className="min-w-0">
        <Mono
          className={cn(
            "block truncate",
            !row.setup && "text-muted-foreground",
          )}
        >
          {row.id}
        </Mono>
        <span className="block truncate text-xs text-muted-foreground">
          {row.sub}
        </span>
      </span>
      {row.setup ? (
        <>
          <span
            data-cell="trigger"
            className="flex min-w-0 items-center gap-1.5"
          >
            <TriggerIcon kind={row.trigger.kind} />
            <span className="truncate">{row.trigger.label}</span>
          </span>
          <span data-cell="next" className="min-w-0">
            {row.live ? (
              <StatusText status={runStatusOf(row.live.state)}>
                {row.next}
              </StatusText>
            ) : (
              <span
                className={cn(
                  "block truncate",
                  row.broken && "text-destructive",
                )}
              >
                {row.next}
              </span>
            )}
            <span
              className="block truncate text-xs text-muted-foreground num"
              title={row.broken ? row.nextSub : undefined}
            >
              {row.nextSub}
            </span>
          </span>
          <span data-cell="recent" className="min-w-0">
            <RunStrip states={row.strip} />
            <span className="block truncate text-xs text-muted-foreground num">
              {row.stripNote}
            </span>
          </span>
          <span data-cell="cost" className="text-right num">
            {row.avgCost}
          </span>
        </>
      ) : (
        <>
          <span className="text-muted-foreground">Not set up yet</span>
          <span className="text-muted-foreground">None</span>
          <span className="text-muted-foreground">No runs</span>
          <span className="text-right text-xs font-medium underline underline-offset-3">
            Set up
          </span>
        </>
      )}
    </Link>
  )
}

function UpcomingLine({ row }: { row: UpcomingRow }) {
  return (
    <Link
      to="/agents/$agentId"
      params={{ agentId: row.agentId }}
      data-upcoming={row.agentId}
      className={cn(
        recentGrid,
        "w-full px-3.5 py-2 text-left text-[0.8125rem] leading-5",
        rowFocus,
      )}
    >
      <span className="text-muted-foreground num">{row.when}</span>
      <StatusText status="scheduled" />
      <span className="truncate">
        <Mono>{row.agentId}</Mono>
      </span>
      <span className="truncate text-muted-foreground num">{row.detail}</span>
      <span className="text-right text-muted-foreground num">
        {row.estimate}
      </span>
      <span />
    </Link>
  )
}

function RecentLine({ run }: { run: Run }) {
  return (
    <Link
      to="/runs/$runId"
      params={{ runId: run.id }}
      data-run={run.id}
      className={cn(
        recentGrid,
        "w-full px-3.5 py-2 text-left text-[0.8125rem] leading-5",
        rowFocus,
      )}
    >
      <span className="text-muted-foreground num">{run.started}</span>
      <StatusText status={run.status} />
      <span className="truncate">
        <Mono>{run.agent}</Mono>{" "}
        <span className="text-xs text-muted-foreground num">#{run.n}</span>
      </span>
      <span className="truncate text-muted-foreground">{run.summary}</span>
      <span className="text-right text-muted-foreground num">{run.dur}</span>
      <span className="text-right text-muted-foreground num">{run.cost}</span>
    </Link>
  )
}

/** The guide to an agent file, in the repository of the app. */
export const agentsGuideUrl =
  "https://github.com/jrnxf/agents/blob/main/docs/agents.md"

/** Home with no agent loaded: one sentence on where an agent file goes. */
function NoAgents({ folder }: { folder: string | null }) {
  return (
    <>
      <SectionLabel count={0}>Agents</SectionLabel>
      <p
        data-section="no-agents"
        className="mt-2 rounded-xl border px-3.5 py-5 text-[0.8125rem] leading-5 text-muted-foreground"
      >
        No agents are loaded. Add an agent file to{" "}
        <Mono>{folder ?? "agents/"}</Mono> and start the service again, as{" "}
        <a
          href={agentsGuideUrl}
          target="_blank"
          rel="noreferrer"
          className="text-foreground underline underline-offset-3 outline-none focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          docs/agents.md
        </a>{" "}
        shows.
      </p>
    </>
  )
}

/** The clock of the header. It keeps its own tick, so the lists do not redraw. */
function Clock() {
  return <>{nowLabel(new Date(useNow()))}</>
}

/** The live and waiting runs. Its clock redraws only this list each second. */
function NowList({ agents }: { agents: ApiAgentEntry[] }) {
  const live = useLive()
  const now = useNow()
  // A run that waits for the owner comes first.
  const runs = [...live].toSorted(nowListOrder)
  return (
    <>
      <SectionLabel count={runs.length}>Now</SectionLabel>
      <div
        data-section="now"
        className="mt-2 divide-y overflow-hidden rounded-xl border"
      >
        {runs.length === 0 && (
          <div className="px-3.5 py-5 text-[0.8125rem] leading-5 text-muted-foreground">
            No run is live and no run waits for you.
          </div>
        )}
        {runs.map((run) => (
          <NowRow
            key={run.id}
            run={run}
            agent={agents.find((a) => a.id === run.agentId)}
            now={now}
          />
        ))}
      </div>
    </>
  )
}

export function HomeScreen() {
  useHashTarget()
  const { data: agents } = useSuspenseAgents()
  if (agents.length === 0) return <EmptyHome />
  return <AgentsHome agents={agents} />
}

/** Home with no agents. With none, no run can be live or come next. */
function EmptyHome() {
  const { data: folder } = useSuspenseAgentsFolder()
  return (
    <div data-screen="home" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Home" sub={<Clock />} />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        <NoAgents folder={folder} />
      </div>
    </div>
  )
}

function AgentsHome({ agents }: { agents: ApiAgentEntry[] }) {
  const { data: schedule } = useSuspenseSchedule()
  const live = useLive()
  const now = useMinute()
  const recent = useSuspenseRecentRuns(agents.map((a) => a.id))
  const runsByAgent = new Map(
    agents.map((a, i) => [a.id, recent[i]?.data.runs ?? []]),
  )
  const rows = agents.map((entry) =>
    homeAgentRow(entry, {
      schedules: schedule.schedules,
      runs: runsByAgent.get(entry.id) ?? [],
      live,
      nowMs: now,
    }),
  )
  const upcoming = upcomingRows(schedule.schedules, runsByAgent, now)
  const finished = newestRuns(
    [...runsByAgent.values()].flat(),
    5,
    "finished",
    now,
  )
  return (
    <div data-screen="home" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Home" sub={<Clock />} />
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        <NowList agents={agents} />

        <TicketsBoundary className="mt-7">
          <Suspense fallback={<TicketsSkeleton className="mt-7" />}>
            <TicketsSection className="mt-7" />
          </Suspense>
        </TicketsBoundary>

        <SectionLabel className="mt-7" count={agents.length}>
          Agents
        </SectionLabel>
        <div
          data-section="agents"
          className="mt-2 overflow-x-auto rounded-xl border"
        >
          <div className="min-w-[38rem]">
            <div
              className={cn(
                agentGrid,
                "border-b bg-subtle px-3.5 py-1.5 text-xs font-medium text-muted-foreground",
              )}
            >
              <span>Agent</span>
              <span>Trigger</span>
              <span>Next run</span>
              <span>Recent runs</span>
              <span className="text-right">Avg cost</span>
            </div>
            <div className="divide-y">
              {rows.map((row) => (
                <AgentRow key={row.id} row={row} />
              ))}
            </div>
          </div>
        </div>

        <SectionLabel className="mt-7">Upcoming and recent</SectionLabel>
        <div
          data-section="upcoming-recent"
          className="mt-2 overflow-x-auto rounded-xl border"
        >
          <div className="min-w-[38rem] divide-y">
            {upcoming.length === 0 && finished.length === 0 && (
              <div className="px-3.5 py-5 text-[0.8125rem] leading-5 text-muted-foreground">
                No run is scheduled and no run has ended yet.
              </div>
            )}
            {upcoming.map((row) => (
              <UpcomingLine key={row.key} row={row} />
            ))}
            {finished.map((run) => (
              <RecentLine key={run.id} run={run} />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
