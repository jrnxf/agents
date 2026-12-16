// The Overview (app shape spec 5.2): the first screen of the Dashboard view.
// A short picture of the fleet: the ticket questions, the Fleet, the numbers
// of this day and the Known issues line.
import { agentTile, nowLabel, todayStats } from "@/api/home-view"
import {
  RECENT_LIMIT,
  useSuspenseAgents,
  useSuspenseAgentsFolder,
  useSuspenseRecentRuns,
  useSuspenseSchedule,
} from "@/api/queries"
import { useLive } from "@/app/live-runs"
import { Fleet, Today } from "@/components/overview/fleet"
import { KnownIssuesLine } from "@/components/overview/known-issues-line"
import { TicketQuestions } from "@/components/overview/questions"
import { Mono, PageHeader, SectionLabel } from "@/components/page"
import { TicketsBoundary } from "@/components/tickets-card"
import { useHashTarget } from "@/hooks/use-hash-target"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type { ApiAgentEntry } from "@platform/http/api-types"

/** The body of the Overview starts 24px after the sidebar, as its header does. */
export const overviewGutter = "px-6"

/** The body scrolls under the header. */
export const overviewBody = "min-h-0 flex-1 overflow-y-auto"

/**
 * One column that fills the main area, as in the app shape mock: the ticket
 * questions, the Fleet, the numbers of this day and the Known issues line.
 * The cap of the old Home keeps a line readable on a very wide window.
 */
export const overviewColumn = "grid max-w-[94rem] gap-y-8 pt-6 pb-10"

/** The guide to an agent file, in the repository of the app. */
export const agentsGuideUrl =
  "https://github.com/jrnxf/agents/blob/main/docs/agents.md"

/** The Overview with no agent loaded: one sentence on where an agent file goes. */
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

export function OverviewScreen() {
  useHashTarget()
  const { data: agents } = useSuspenseAgents()
  if (agents.length === 0) return <EmptyOverview />
  return <AgentsOverview agents={agents} />
}

/** The Overview with no agents. With none, no run can be live or come next. */
function EmptyOverview() {
  const { data: folder } = useSuspenseAgentsFolder()
  return (
    <div data-screen="overview" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Overview" sub={<Clock />} />
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto pt-5 pb-8",
          overviewGutter,
        )}
      >
        <NoAgents folder={folder} />
      </div>
    </div>
  )
}

function AgentsOverview({ agents }: { agents: ApiAgentEntry[] }) {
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
    <div data-screen="overview" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Overview" sub={<Clock />} />
      <div className={overviewBody}>
        <div className={cn(overviewColumn, overviewGutter)}>
          {/* What waits on the owner comes first. */}
          <TicketsBoundary>
            <TicketQuestions />
          </TicketsBoundary>
          <Fleet tiles={tiles} />
          <Today stats={stats} />
          <KnownIssuesLine />
        </div>
      </div>
    </div>
  )
}
