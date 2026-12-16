// The pending screens of the routes. Each one keeps the frame of its screen
// (the header, the paddings, the borders) and puts skeleton blocks where the
// data goes, so nothing moves when the data comes in.

import { nowLabel } from "@/api/home-view"
import { keys } from "@/api/keys"
import { queryClient, useAgents } from "@/api/queries"
import { showTickets, type TicketsData } from "@/api/tickets-view"
import { activityGrid, activityRow } from "@/components/home/activity"
import {
  FLEET_TILES,
  railLabel,
  setupTileRows,
  statList,
  tileBox,
  tileGrid,
} from "@/components/home/fleet"
import { sectionLabel } from "@/components/home/parts"
import {
  WAITING_SHOWN,
  waitingGrid,
  waitingRow,
} from "@/components/home/waiting"
import {
  FINDING_GROUPS,
  findingButtons,
  findingGrid,
  findingList,
} from "@/components/known-issues"
import { PageHeader, SectionLabel, SidebarButton } from "@/components/page"
import { FeedToolbar, RunsFeedSkeleton } from "@/components/runs-feed"
import { startFooter } from "@/components/start-dialog"
import { TICKETS_BOX, type TicketsBox } from "@/components/ticket-graph"
import { Skeleton } from "@/components/ui/skeleton"
import { recall } from "@/lib/remember"
import { cn } from "@/lib/utils"
import { homeBody, homeGutter, homePanes, homeRail } from "@/routes/home"
import { FindingViews, issuesBody } from "@/routes/known-issues"
import {
  heroGrid,
  heroNote,
  machineCard,
  sandboxesCard,
  machinePane,
  relayCard,
  relayText,
  smallGrid,
} from "@/routes/machine"
import { newThreadCard } from "@/routes/new-thread"
import { scheduleButtons, scheduleGrid, scheduleList } from "@/routes/schedule"
import { ticketsBody, ticketsWidth } from "@/routes/tickets"

import type { AgentListResponse } from "@platform/http/api-types"

/** Two lines of text: a value and a smaller note under it. */
function TwoLines({ top, bottom }: { top: string; bottom: string }) {
  return (
    <span className="grid gap-1.5 py-0.5">
      <Skeleton className={cn("h-3.5", top)} />
      <Skeleton className={cn("h-3", bottom)} />
    </span>
  )
}

/**
 * The home screen keeps a place for the Tickets section only when the last
 * read showed it, so the section is not a box that comes and goes. A first
 * load has no read yet, and asks what the last visit showed.
 */
export function ticketsShown(): boolean {
  const data = queryClient.getQueryData<TicketsData>(keys.tickets)
  if (data) return showTickets(data)
  return Boolean(recall<TicketsBox>(TICKETS_BOX))
}

/**
 * The tiles of the rail, true for an agent that is set up: from the last
 * read of the agents, then from the last visit, then six.
 */
function tileShapes(): boolean[] {
  const data = queryClient.getQueryData<AgentListResponse>(keys.agents)
  if (data) return data.agents.map((entry) => entry.kind === "agent")
  return recall<boolean[]>(FLEET_TILES) ?? Array.from({ length: 6 }, () => true)
}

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

/**
 * "Waiting for you" with the rows of the last visit, or nothing when it had
 * none, so the sections under it do not move when the page comes.
 */
function WaitingSkeleton() {
  const shown = recall<number>(WAITING_SHOWN) ?? 0
  if (shown <= 0) return null
  return (
    <section aria-busy>
      <SectionLabel className={sectionLabel}>Waiting for you</SectionLabel>
      <div className={cn(waitingGrid, "mt-1")}>
        {Array.from({ length: Math.min(shown, 5) }, (_, row) => (
          <div key={row} className={waitingRow}>
            <Skeleton className="h-3 w-9" />
            <Skeleton className="size-1.5" />
            <Skeleton className="h-3.5 w-3/5" />
            <Skeleton className="h-6 w-28" />
          </div>
        ))}
      </div>
    </section>
  )
}

export function HomeSkeleton() {
  return (
    <div data-screen="home" aria-busy className="flex h-full min-h-0 flex-col">
      <PageHeader
        title="Overview"
        // oxlint-disable-next-line react/purity -- the skeleton shows the day of this render
        sub={nowLabel(new Date())}
      />
      <div className={cn(homeBody, "overflow-hidden")}>
        <div className={cn(homePanes, homeGutter)}>
          <div className="grid min-w-0 gap-y-10">
            <WaitingSkeleton />
            {ticketsShown() && <TicketsSkeleton />}
            <section>
              <SectionLabel className={sectionLabel}>Activity</SectionLabel>
              <div className={cn(activityGrid, "mt-1")}>
                {["w-3/5", "w-4/5", "w-2/3", "w-1/2", "w-1/3"].map((width) => (
                  <div key={width} className={cn(activityRow, "h-8")}>
                    <Skeleton className="h-3 w-9" />
                    <Skeleton className="size-1.5" />
                    <div className={width}>
                      <Skeleton className="h-3.5" />
                    </div>
                    <Skeleton className="ml-auto h-3 w-10" />
                    <Skeleton className="ml-auto h-3 w-9" />
                  </div>
                ))}
              </div>
              <div className="mt-1 flex h-7 items-center px-2">
                <Skeleton className="h-3 w-24" />
              </div>
            </section>
          </div>
          <div className={homeRail}>
            <section className="min-w-0">
              <SectionLabel className={railLabel}>Fleet</SectionLabel>
              <div className={cn(tileGrid, "mt-1")}>
                {tileShapes().map((setup, tile) =>
                  setup ? (
                    <div
                      key={tile}
                      className={cn("rounded-lg border bg-card", tileBox)}
                    >
                      <div className="flex h-4 items-center">
                        <Skeleton className="h-3 w-24" />
                      </div>
                      <div className="flex h-4 items-center">
                        <Skeleton className="h-3 w-8" />
                      </div>
                      <div className="col-span-full flex h-4 items-center gap-1.5">
                        <Skeleton className="size-1.5" />
                        <Skeleton className="h-3 w-20" />
                      </div>
                      <Skeleton className="col-span-full h-5 w-29.5" />
                    </div>
                  ) : (
                    <div
                      key={tile}
                      className={cn(
                        "rounded-lg border",
                        tileBox,
                        setupTileRows,
                      )}
                    >
                      <div className="col-span-full flex items-center">
                        <Skeleton className="h-3 w-24" />
                      </div>
                      <div className="col-span-full grid content-center gap-1.5">
                        <Skeleton className="h-3 w-full" />
                        <Skeleton className="h-3 w-2/3" />
                      </div>
                      <div className="col-span-full flex items-end">
                        <Skeleton className="h-6 w-16" />
                      </div>
                    </div>
                  ),
                )}
              </div>
            </section>
            <section className="min-w-0">
              <SectionLabel className={railLabel}>Today</SectionLabel>
              <div className={cn(statList, railLabel)}>
                {["w-6", "w-12", "w-4", "w-16"].map((width) => (
                  <div key={width}>
                    <div className="flex h-4 items-center">
                      <Skeleton className="h-3 w-14" />
                    </div>
                    <div className={cn("mt-0.5 flex h-6 items-center", width)}>
                      <Skeleton className="h-4 w-full" />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * A skeleton with the box of a text: its width, its line and its baseline.
 * The text holds the place and does not show. The bar lies over it.
 */
function Ghost({
  children,
  className,
  bar = "h-3",
}: {
  children: string
  className?: string
  /** The height of the bar. */
  bar?: string
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative whitespace-nowrap select-none",
        className,
        "text-transparent",
      )}
    >
      {children}
      <Skeleton
        className={cn("absolute inset-x-0 top-1/2 -translate-y-1/2", bar)}
      />
    </span>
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
 * The new thread page while the agents load: the card of the start form, with
 * three agent rows, the input and the line of what the run pays with.
 */
export function NewThreadSkeleton() {
  return (
    <div
      data-screen="new-thread"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="New thread" />
      <div className="min-h-0 flex-1 overflow-hidden px-6 py-8">
        <div className={newThreadCard}>
          <div className="flex flex-col gap-4 px-5 pb-5">
            <div className="grid gap-1.5">
              {["w-16", "w-24", "w-20"].map((width) => (
                <div
                  key={width}
                  className="flex h-13.5 items-center gap-3 rounded-lg border px-3"
                >
                  <div className="size-3.5 overflow-hidden rounded-full">
                    <Skeleton className="size-full" />
                  </div>
                  <div className="grid flex-1 gap-1.5">
                    <div className={width}>
                      <Skeleton className="h-3" />
                    </div>
                    <Skeleton className="h-3 w-40" />
                  </div>
                </div>
              ))}
            </div>
            <div className="h-26 overflow-hidden rounded-lg">
              <Skeleton className="size-full" />
            </div>
            <div className="h-9 overflow-hidden rounded-lg">
              <Skeleton className="size-full" />
            </div>
          </div>
          <div className={startFooter}>
            <div className="h-7 w-28 overflow-hidden rounded-md">
              <Skeleton className="size-full" />
            </div>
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
  const { data: agents } = useAgents()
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

const HERO = [
  {
    title: "CPU",
    meta: "12 CPUs",
    value: "0.00",
    unit: "load, 1m",
    note: heroNote.cpu("0.00", "0.00", "0.00"),
  },
  {
    title: "Memory",
    meta: "16 GiB in all",
    value: "0.0 GiB",
    unit: "free",
    note: heroNote.memory("0.0 GiB", "000 MiB"),
  },
  {
    title: "Live runs",
    meta: "limit 4",
    value: "0 of 4",
    unit: "run now",
    note: heroNote.runs("0"),
  },
]

const SMALL = [
  { title: "Disk", meta: "", value: "00 GiB", unit: "free, 00%" },
  { title: "Postgres", meta: "v00", value: "000 MiB", unit: "" },
  { title: "Job queue", meta: "", value: "0", unit: "jobs wait" },
  { title: "Uptime", meta: "", value: "00d 00h", unit: "v0.0.0" },
]

// The normal outcomes of a message, each with a count.
const RELAY_LEGEND = ["0 started", "0 repeat", "00 ignored"]

/**
 * The Machine screen while the host answers: eight cards with their titles,
 * and the Sandboxes card as a ninth when it shows. Each value is a bar with
 * the box of a usual value, and each note wraps as its sentence will, so the
 * cards have their final size. The Relay card has the box of a relay that is
 * on and has no problem.
 */
export function MachineSkeleton() {
  // The Sandboxes card shows when an agent has a workspace. The agents are
  // in before this screen in most cases, so the card holds its place.
  const { data: agents } = useAgents()
  const sandboxes = agents?.some(
    (agent) => agent.kind === "agent" && agent.workspace !== null,
  )
  return (
    <div
      data-screen="machine"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="Machine" sub={<Ghost>updated 0s ago</Ghost>} />
      <div className={cn(machinePane, "overflow-hidden")}>
        <div className={heroGrid}>
          {HERO.map((card) => (
            <section
              key={card.title}
              data-slot="machine-card"
              className={machineCard.hero}
            >
              <div className={machineCard.head}>
                <h4 className={machineCard.title}>{card.title}</h4>
                <Ghost className={machineCard.meta}>{card.meta}</Ghost>
              </div>
              <div className={machineCard.heroValue}>
                <Ghost
                  bar="h-8 rounded-md"
                  className="text-4xl leading-10 font-medium tracking-tight num"
                >
                  {card.value}
                </Ghost>
                <span className="text-[0.8125rem] whitespace-nowrap text-muted-foreground">
                  {card.unit}
                </span>
              </div>
              <Skeleton className={cn(machineCard.heroChart, "rounded-md")} />
              <div aria-hidden className={machineCard.heroNote}>
                <Skeleton className="inline box-decoration-clone text-transparent select-none">
                  {card.note}
                </Skeleton>
              </div>
            </section>
          ))}
        </div>
        <div className={smallGrid}>
          {SMALL.map((card) => (
            <section
              key={card.title}
              data-slot="machine-card"
              className={machineCard.small}
            >
              <div className={machineCard.head}>
                <h4 className={machineCard.title}>{card.title}</h4>
                {card.meta && (
                  <Ghost className={machineCard.meta}>{card.meta}</Ghost>
                )}
              </div>
              <div className={machineCard.smallValue}>
                <Ghost bar="h-4" className="text-lg leading-6 font-medium num">
                  {card.value}
                </Ghost>
                {card.unit && (
                  <Ghost className="text-xs num">{card.unit}</Ghost>
                )}
                <Skeleton className={machineCard.smallChart} />
              </div>
            </section>
          ))}
          {sandboxes && (
            <section data-slot="machine-card" className={sandboxesCard.card}>
              <div className={machineCard.head}>
                <h4 className={machineCard.title}>Sandboxes</h4>
                <Ghost className={machineCard.meta}>0 GiB of memory each</Ghost>
              </div>
              <div className={sandboxesCard.halves}>
                {[
                  { value: "0", unit: "of 0 running" },
                  { value: "0.0 GiB", unit: "of 00 GiB disk" },
                ].map((half, index) => (
                  <div
                    key={half.unit}
                    className={index === 1 ? sandboxesCard.second : undefined}
                  >
                    <div className={machineCard.smallValue}>
                      <Ghost
                        bar="h-4"
                        className="text-lg leading-6 font-medium num"
                      >
                        {half.value}
                      </Ghost>
                      <Ghost className="text-xs num">{half.unit}</Ghost>
                      <Skeleton
                        className={cn(
                          sandboxesCard.meter,
                          "h-1.5 rounded-full",
                        )}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
          <section data-slot="machine-card" className={relayCard.card}>
            <div className={machineCard.head}>
              <h4 className={machineCard.title}>Relay</h4>
              <div className={relayCard.flags}>
                <Skeleton className="h-5 w-24 rounded-4xl" />
              </div>
            </div>
            <div className={relayCard.value}>
              <Ghost bar="h-4" className="text-lg leading-6 font-medium num">
                00s ago
              </Ghost>
              <span className="text-xs whitespace-nowrap text-muted-foreground">
                {relayText.unit}
              </span>
            </div>
            <Skeleton className={relayCard.bar} />
            <div className={relayCard.legend}>
              {RELAY_LEGEND.map((item) => (
                <span key={item} className="whitespace-nowrap">
                  <i className={relayCard.mark} />
                  <Ghost>{item}</Ghost>
                </span>
              ))}
              <span className="whitespace-nowrap">{relayText.window}</span>
            </div>
            <div className={relayCard.note}>
              <Ghost>No error since the service started.</Ghost>
            </div>
          </section>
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

function UsageCardSkeleton() {
  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-baseline justify-between">
        <Skeleton className="h-3.5 w-32" />
        <Skeleton className="h-3 w-24" />
      </div>
      <div className="mt-3 flex items-baseline gap-2">
        <Skeleton className="h-8 w-20" />
        <Skeleton className="h-3.5 w-32" />
      </div>
      <Skeleton className="mt-3 h-2 w-full rounded-full" />
      <div className="mt-3 border-t pt-3">
        <Skeleton className="h-3 w-3/4" />
      </div>
    </div>
  )
}

export function UsageSkeleton() {
  return (
    <div data-screen="usage" aria-busy className="flex h-full min-h-0 flex-col">
      <PageHeader title="Usage" sub={<Skeleton className="h-3.5 w-56" />} />
      <div className="@container/usage min-h-0 flex-1 overflow-hidden px-6 pt-5 pb-8">
        <div className="grid items-start gap-3 @2xl/usage:grid-cols-2">
          <UsageCardSkeleton />
          <UsageCardSkeleton />
        </div>
        <Skeleton className="mt-3 h-3 w-96 max-w-full" />
        <SectionLabel className="mt-7">Budget for each agent</SectionLabel>
        <div className="mt-2 overflow-hidden rounded-xl border">
          <div className="border-b bg-subtle px-3.5 py-1.5 text-xs">&nbsp;</div>
          <div className="divide-y">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="px-3.5 py-2.5">
                <TwoLines top="w-48" bottom="w-full" />
              </div>
            ))}
          </div>
        </div>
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
