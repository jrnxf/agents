import { Suspense } from "react"

import { agentTile, nowLabel, todayStats } from "@/api/home-view"
import {
  RECENT_LIMIT,
  useSuspenseAgents,
  useSuspenseAgentsFolder,
  useSuspenseRecentRuns,
  useSuspenseSchedule,
} from "@/api/queries"
import { useLive } from "@/app/live-runs"
import { TicketsSkeleton, ticketsShown } from "@/app/skeletons"
import { Activity } from "@/components/home/activity"
import { Fleet, Today } from "@/components/home/fleet"
import { KnownIssuesLine } from "@/components/home/known-issues-line"
import { WaitingForYou } from "@/components/home/waiting"
import { Mono, PageHeader, SectionLabel } from "@/components/page"
import { TicketsSection } from "@/components/ticket-graph"
import { TicketsBoundary } from "@/components/tickets-card"
import { useHashTarget } from "@/hooks/use-hash-target"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type { ApiAgentEntry } from "@platform/http/api-types"

/** The body of Home starts 24px after the sidebar, as its header does. */
export const homeGutter = "px-6"

/**
 * The body of Home scrolls, and it is the container that the two panes ask
 * for their layout: its width puts the rail beside the left pane or under
 * it, and its height caps the sticky rail.
 */
export const homeBody = "min-h-0 flex-1 overflow-y-auto [container:home/size]"

/**
 * The two panes. Only the left one grows, up to a cap on the right side.
 * From 1100px the rail sits beside it. Below that it drops under it.
 */
export const homePanes =
  "grid max-w-[94rem] grid-cols-1 items-start gap-x-11 gap-y-10 pt-6 pb-10 @min-[1100px]/home:grid-cols-[minmax(0,1fr)_29.25rem]"

/**
 * The rail stays in view while the left pane scrolls. It scrolls by itself
 * only when it is taller than the window. The 4px around it keep a focus
 * ring of a tile from the cut of its scroll box.
 */
export const homeRail =
  "grid min-w-0 max-w-[40rem] gap-y-8 @min-[1100px]/home:sticky @min-[1100px]/home:top-5 @min-[1100px]/home:-m-1 @min-[1100px]/home:max-h-[calc(100cqh-2.5rem)] @min-[1100px]/home:max-w-none @min-[1100px]/home:overflow-x-hidden @min-[1100px]/home:overflow-y-auto @min-[1100px]/home:overscroll-contain @min-[1100px]/home:p-1 @min-[1100px]/home:[scrollbar-width:thin]"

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
        className="mt-2 rounded-xl border px-3.5 py-5 text-ui leading-5 text-muted-foreground"
      >
        No agents are loaded. Add an agent folder to{" "}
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
      <PageHeader title="Overview" sub={<Clock />} />
      <div
        className={cn("min-h-0 flex-1 overflow-y-auto pt-5 pb-8", homeGutter)}
      >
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
  const tiles = agents.map((entry) =>
    agentTile(entry, {
      schedules: schedule.schedules,
      runs: runsByAgent.get(entry.id) ?? [],
      live,
      nowMs: now,
    }),
  )
  const stats = todayStats(runsByAgent, schedule.schedules, RECENT_LIMIT, now)
  return (
    <div data-screen="home" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Overview" sub={<Clock />} />
      <div className={homeBody}>
        <div className={cn(homePanes, homeGutter)}>
          <div data-pane="main" className="grid min-w-0 gap-y-10">
            <WaitingForYou />
            <TicketsBoundary>
              <Suspense
                // No place for a section that the last read did not show.
                fallback={ticketsShown() ? <TicketsSkeleton /> : null}
              >
                <TicketsSection />
              </Suspense>
            </TicketsBoundary>
            <Activity
              runs={[...runsByAgent.values()].flat()}
              today={stats.runs}
            />
          </div>
          <div data-pane="rail" className={homeRail}>
            <Fleet tiles={tiles} />
            <Today stats={stats} />
            <KnownIssuesLine />
          </div>
        </div>
      </div>
    </div>
  )
}
