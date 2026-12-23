// The pending screens of the routes. Each one keeps the frame of its screen
// (the header, the paddings, the borders) and puts skeleton blocks where the
// data goes, so nothing moves when the data comes in.

import { nowLabel } from "@/api/home-view"
import { useAgents } from "@/api/queries"
import {
  FINDING_GROUPS,
  findingButtons,
  findingGrid,
  findingList,
} from "@/components/known-issues"
import { sectionLabel } from "@/components/overview/parts"
import { PageHeader, SectionLabel, SidebarButton } from "@/components/page"
import { FeedToolbar, RunsFeedSkeleton } from "@/components/runs-feed"
import { TICKETS_BOX, type TicketsBox } from "@/components/ticket-graph"
import { Skeleton } from "@/components/ui/skeleton"
import { recall } from "@/lib/remember"
import { readsHost } from "@/lib/shell"
import { cn } from "@/lib/utils"
import { FindingViews, issuesBody } from "@/routes/known-issues"
import { NewThreadHero, newThreadColumn } from "@/routes/new-thread"
import {
  profileCard,
  profileColumn,
  profilePane,
} from "@/routes/repository-profile"
import { scheduleButtons, scheduleGrid, scheduleList } from "@/routes/schedule"
import { ticketsBody, ticketsWidth } from "@/routes/tickets"

/** Gives the skeleton the height that the section had at this width on the last visit. */
function keepTicketsHeight(el: HTMLElement | null) {
  const box = recall<TicketsBox>(TICKETS_BOX)
  if (el && box && box.width === el.clientWidth) {
    el.style.minHeight = `${box.height}px`
  }
}

/**
 * The Tickets section: the head of one list, three nodes of its graph, and
 * the legend. A node has the box of a real one with a title of two lines.
 */
export function TicketsSkeleton({
  className,
  labeled = true,
}: {
  className?: string
  /** False on the Tickets screen, where the page header names the graph. */
  labeled?: boolean
}) {
  return (
    <section ref={keepTicketsHeight} aria-busy className={className}>
      {labeled && <SectionLabel className={sectionLabel}>Tickets</SectionLabel>}
      <div className={cn(labeled && "mt-3")}>
        <div className="mb-3 flex h-4 items-center gap-2.5 pl-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3 w-14" />
          <Skeleton className="h-1 w-12" />
          <Skeleton className="h-3 w-16" />
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-x-12 gap-y-4">
          {["w-4/5", "w-3/5", "w-2/3"].map((width) => (
            <div
              key={width}
              className="rounded-lg border bg-card px-3.5 pt-3 pb-3.25"
            >
              <div className="flex h-4 items-center gap-2">
                <Skeleton className="size-3 flex-none rounded-full" />
                <Skeleton className="h-3 w-8" />
                <Skeleton className="ml-auto h-3 w-14" />
              </div>
              <div className="mt-2 grid h-9 content-center gap-1.5">
                <Skeleton className="h-3 w-full" />
                <div className={width}>
                  <Skeleton className="h-3" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-6 flex h-4 items-center pl-2">
        <Skeleton className="h-2.5 w-44" />
      </div>
    </section>
  )
}

/** The Tickets screen: its header, and the graph of one list. */
export function TicketsScreenSkeleton() {
  return (
    <div
      data-screen="tickets"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="Tickets" />
      <div className={cn(ticketsBody, "overflow-hidden")}>
        <TicketsSkeleton labeled={false} className={ticketsWidth} />
      </div>
    </div>
  )
}

/** One line of text, 20 px high, with a bar in its middle. */
function Line({ bar, className }: { bar: string; className?: string }) {
  return (
    <span className={cn("flex h-5 items-center", className)}>
      <Skeleton className={bar} />
    </span>
  )
}

/**
 * The left group of the composer foot as bars, near the real widths: the
 * add button, the agent picker and the repository label.
 */
const SKELETON_TOOLS = ["w-7 rounded-md", "w-29 rounded-md", "w-28 rounded-md"]

/** The right group: the model and effort pickers. Send follows them. */
const SKELETON_OPTIONS = ["w-22 rounded-md", "w-20 rounded-md"]

/**
 * The new thread page while the agents load: the hero, the box of the
 * composer with its foot, and one row of chips.
 */
export function NewThreadSkeleton() {
  return (
    <div
      data-screen="new-thread"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="New thread" thread />
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-hidden px-6 pt-6 pb-16">
        <div className={newThreadColumn}>
          <NewThreadHero />
          {/* The box of the composer at its size: the 48px text field, then
              the foot. As in the composer, the right group wraps to a second
              row when the two groups do not fit (a phone), and each group
              wraps its own bars when they do not fit in one row (a phone at
              200% zoom), so the page does not move when the composer comes. */}
          <div className="flex flex-col rounded-xl border bg-card">
            <div className="h-12 px-4 pt-4">
              <Line bar="h-3 w-48" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 px-2.5 pt-1.5 pb-2.5">
              <div className="flex min-h-8 flex-wrap items-center gap-1">
                {SKELETON_TOOLS.map((bar) => (
                  <div key={bar} className={cn("h-7 overflow-hidden", bar)}>
                    <Skeleton className="size-full" />
                  </div>
                ))}
              </div>
              <div className="ml-auto flex min-h-8 flex-wrap items-center justify-end-safe gap-1">
                {SKELETON_OPTIONS.map((bar) => (
                  <div key={bar} className={cn("h-7 overflow-hidden", bar)}>
                    <Skeleton className="size-full" />
                  </div>
                ))}
                <div className="ml-1 size-7 overflow-hidden rounded-full">
                  <Skeleton className="size-full" />
                </div>
              </div>
            </div>
          </div>
          <div className="flex justify-center gap-2">
            {["w-28", "w-32", "w-24"].map((width) => (
              <div
                key={width}
                className={cn("h-7 overflow-hidden rounded-full", width)}
              >
                <Skeleton className="size-full" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/** The Runs screen while its first feed loads: the header and the list. */
export function RunsSkeleton() {
  return (
    <div data-screen="runs" aria-busy className="flex h-full min-h-0 flex-col">
      <PageHeader title="Runs" toolbar={<FeedToolbar />} />
      <RunsFeedSkeleton agentColumn className="flex-1" />
    </div>
  )
}

const scheduleButton = "h-7 rounded-lg"

/** A row of a schedule: the wait, the agent, the words, the cron, 3 buttons. */
function ScheduleRowSkeleton({ words }: { words: string }) {
  return (
    <div data-slot="schedule-row" className={scheduleGrid}>
      <span className="min-w-0">
        <Line bar="h-3.5 w-16" />
        <Line bar="h-3 w-10" />
      </span>
      <span className="min-w-0">
        {/* A narrow list has the agent on its own line. */}
        <Line bar="h-3.5 w-24" className="@xl/schedule:hidden" />
        <Line bar={cn("h-3.5", words)} />
        <Line bar="h-3 w-20" />
      </span>
      <span className={scheduleButtons}>
        <Skeleton
          className={cn(scheduleButton, "w-7 @xl/schedule:w-[4.5rem]")}
        />
        <Skeleton
          className={cn(scheduleButton, "w-7 @xl/schedule:w-[5.75rem]")}
        />
        <Skeleton className={cn(scheduleButton, "w-[5.25rem]")} />
      </span>
    </div>
  )
}

/** The row of an agent with no schedule: one line, and a button if it has a manual trigger. */
function NoScheduleRowSkeleton({ manual }: { manual: boolean }) {
  return (
    <div data-slot="schedule-row" className={scheduleGrid}>
      <Line bar="h-3.5 w-[4.5rem]" />
      <span className="min-w-0">
        <Line bar="h-3.5 w-24" className="@xl/schedule:hidden" />
        <Line bar="h-3.5 w-36 @xl/schedule:w-64" />
      </span>
      {manual && (
        <span className={scheduleButtons}>
          <Skeleton className={cn(scheduleButton, "w-[5.25rem]")} />
        </span>
      )}
    </div>
  )
}

const WORDS = ["w-44", "w-56", "w-40"]

/**
 * The Schedule screen while its schedules load. The sidebar has the agents
 * with their triggers, so the list has a row for each schedule and for each
 * agent with none. Before the agents are in, it has three rows.
 */
export function ScheduleSkeleton() {
  const { data: agents } = useAgents(readsHost)
  const known = agents?.filter((agent) => agent.kind === "agent")
  const schedules = known?.reduce(
    (sum, agent) =>
      sum + agent.triggers.filter((t) => t.kind === "schedule").length,
    0,
  )
  const none = known?.filter(
    (agent) => !agent.triggers.some((t) => t.kind === "schedule"),
  )
  return (
    <div
      data-screen="schedule"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      {/* oxlint-disable-next-line react/purity -- the skeleton shows the day of this render */}
      <PageHeader title="Schedule" sub={nowLabel(new Date())} />
      <div className="@container/schedule min-h-0 flex-1 overflow-hidden px-6 pt-5 pb-8">
        <SectionLabel>Up next</SectionLabel>
        <div data-section="up-next" className={scheduleList}>
          {Array.from({ length: schedules ?? 3 }, (_, row) => (
            <ScheduleRowSkeleton
              key={row}
              words={WORDS[row % WORDS.length] ?? "w-44"}
            />
          ))}
          {none?.map((agent) => (
            <NoScheduleRowSkeleton
              key={agent.id}
              manual={agent.triggers.some((t) => t.kind === "manual")}
            />
          ))}
        </div>
        <SectionLabel className="mt-7">
          Missed and skipped slots, last 7 days
        </SectionLabel>
        {/* Most days no slot was missed: one line, as tall as a row. */}
        <div data-section="missed" className={scheduleList}>
          <div data-slot="schedule-row" className="px-3.5 py-5">
            <Line bar="h-3.5 w-36" />
          </div>
        </div>
        <SectionLabel className="mt-7">Reminders</SectionLabel>
        {/* Most days no reminder is pending: one line, as tall as a row. */}
        <div data-section="reminders" className={scheduleList}>
          <div data-slot="schedule-row" className="px-3.5 py-5">
            <Line bar="h-3.5 w-36" />
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * One run in the transcript while it loads: the message, then the reply.
 * The run page shows it for its own run, and the transcript for an earlier
 * run of the chat, so the run fills in its place with little shift.
 */
export function RunTranscriptSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="ml-auto h-10 w-48 rounded-2xl" />
      {[0, 1].map((step) => (
        <div key={step} className="grid gap-2 py-1">
          <Skeleton className="h-3.5 w-1/3" />
          <Skeleton className="h-3.5 w-11/12" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
      ))}
    </div>
  )
}

/** The run view while the run row and the first frames of its stream load. */
export function RunSkeleton() {
  // The shape of the run screen: the slim header, the chat and the composer.
  return (
    <div data-screen="run" aria-busy className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b px-4 md:px-5">
        <div className="mx-auto flex min-h-14 w-full max-w-3xl items-center gap-2.5 py-2">
          <SidebarButton />
          <Skeleton className="size-4 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="flex h-5 items-center">
              <Skeleton className="h-3.5 w-48 max-w-full" />
            </span>
            <span className="flex h-4 items-center">
              <Skeleton className="h-3 w-64 max-w-full" />
            </span>
          </div>
          <Skeleton className="h-6 w-24 shrink-0 rounded-md" />
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden px-4 md:px-5">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pt-[1.375rem] pb-5">
          <RunTranscriptSkeleton />
          <Skeleton className="h-[3.75rem] w-full max-w-lg rounded-xl" />
        </div>
      </div>
      <div className="shrink-0 px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-5">
        <Skeleton className="mx-auto h-[6.125rem] w-full max-w-3xl rounded-2xl" />
      </div>
    </div>
  )
}

const FINDING_TITLES = ["w-3/5", "w-2/5", "w-1/2", "w-2/3", "w-1/3"]

/**
 * The Known issues screen while the findings load: the views, the two
 * filters, and the groups of the last visit with their rows. A first visit
 * gets one group of three rows.
 */
export function KnownIssuesSkeleton() {
  const groups = recall<[string, number][]>(FINDING_GROUPS) ?? [["Open", 3]]
  return (
    <div
      data-screen="known-issues"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader
        title="Known issues"
        toolbar={<FindingViews view="active" />}
      />
      <div className={cn(issuesBody, "overflow-hidden")}>
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-7 w-28" />
          <Skeleton className="h-7 w-36" />
        </div>
        {groups.map(([label, count]) => (
          <section key={label} className="mt-5">
            <SectionLabel>{label}</SectionLabel>
            <div className={findingList}>
              {Array.from({ length: Math.min(count, 8) }, (_, row) => (
                <div key={row} className={findingGrid}>
                  <Skeleton className="mt-2 size-1.5 @2xl/issues:mt-0" />
                  <span className="grid min-w-0">
                    <Line
                      bar={cn(
                        "h-3.5 w-full",
                        FINDING_TITLES[row % FINDING_TITLES.length],
                      )}
                    />
                    <Line bar="h-3 w-72 max-w-full" />
                  </span>
                  <span className={findingButtons}>
                    <Skeleton className="size-7" />
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

/**
 * The run profile page while the service reads the default branch: the
 * state card, the five limits and one file block.
 */
export function RepositoryProfileSkeleton({
  repository,
}: {
  repository: string
}) {
  return (
    <div
      data-screen="profile"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="Run profile" sub={repository} />
      <div className={cn(profilePane, "overflow-hidden")}>
        <div className={profileColumn}>
          <section>
            <SectionLabel>State</SectionLabel>
            <div className={profileCard}>
              <div className="flex items-start gap-4 px-3.5 py-3">
                <span className="grid grow gap-1.5 py-0.5">
                  <Skeleton className="h-3.5 w-48" />
                  <Skeleton className="h-3 w-80 max-w-full" />
                </span>
                <Skeleton className="h-7 w-20" />
              </div>
            </div>
          </section>
          <section>
            <SectionLabel>Limits</SectionLabel>
            <div className={profileCard}>
              {[0, 1, 2, 3, 4].map((row) => (
                <div
                  key={row}
                  className="flex h-9 items-center gap-4 px-3.5 not-first:border-t"
                >
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="ml-auto h-3.5 w-14" />
                </div>
              ))}
            </div>
          </section>
          <section className="flex flex-col gap-2">
            <SectionLabel>Files</SectionLabel>
            <Skeleton className="h-64" />
          </section>
        </div>
      </div>
    </div>
  )
}
