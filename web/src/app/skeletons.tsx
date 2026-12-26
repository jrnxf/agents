// The pending screens of the routes. Each one keeps the frame of its screen
// (the header, the paddings, the borders) and puts skeleton blocks where the
// data goes, so nothing moves when the data comes in.

import { useQueryClient } from "@tanstack/react-query"
import { BotIcon, FolderGit2Icon, FolderXIcon } from "lucide-react"

import { nowLabel } from "@/api/home-view"
import {
  type FootFaces,
  footFaces,
  footKey,
  keptFootFaces,
  type StartAgent,
  textAgents,
} from "@/api/new-thread-view"
import { agentsQuery, recentQuery, useAgents } from "@/api/queries"
import { lastRepository } from "@/api/repository-view"
import { PromptInputButton } from "@/components/ai/prompt-input"
import {
  FINDING_GROUPS,
  findingButtons,
  findingGrid,
  findingList,
} from "@/components/known-issues"
import { COMPOSER_BOX, COMPOSER_FOOT } from "@/components/new-thread/composer"
import { Chevron, fixedLabel, monoName } from "@/components/new-thread/pickers"
import { RunNowSkeleton } from "@/components/new-thread/run-now"
import { sectionLabel } from "@/components/overview/parts"
import { PageHeader, SectionLabel, SidebarButton } from "@/components/page"
import { expectedRepository } from "@/components/repository-field"
import { composerPlaceholder, RUN_FIELD } from "@/components/run/composer"
import {
  type DrawnFace,
  drawnFace,
  keptRunFace,
  useDrawnFace,
} from "@/components/run/kept-face"
import { FeedToolbar, RunsFeedSkeleton } from "@/components/runs-feed"
import { TICKETS_BOX, type TicketsBox } from "@/components/ticket-graph"
import { Skeleton } from "@/components/ui/skeleton"
import { savedHeight } from "@/hooks/use-saved-box"
import { recall } from "@/lib/remember"
import { readsHost } from "@/lib/shell"
import { useWantedDefaults } from "@/lib/thread-defaults"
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

import type { ReactNode } from "react"

/** Gives the skeleton the height that the section had at this width on the last visit. */
function keepTicketsHeight(el: HTMLElement | null) {
  const box = recall<TicketsBox>(TICKETS_BOX)
  if (el && box && box.width === el.clientWidth) {
    el.style.minHeight = `${box.height}px`
  }
}

/**
 * Gives the box of the new thread composer the height that the real one had
 * at rest at this width on the last visit. Its repository can wrap the foot.
 */
function keepComposerHeight(el: HTMLElement | null) {
  if (el === null) return
  const height = savedHeight(COMPOSER_BOX, el.clientWidth)
  if (height !== null) el.style.minHeight = `${height}px`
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

/** One bar of the composer foot, 28px high in a 32px row. */
function FootBar({ bar }: { bar: string }) {
  return (
    <div className={cn("h-7 overflow-hidden", bar)}>
      <Skeleton className="size-full" />
    </div>
  )
}

/**
 * A bar in the shape of a picker of the new thread foot: the real button,
 * with its icon, its name and its chevron in transparent text under a skeleton.
 * It has the width of the real picker and shrinks only where the real one
 * does (the agent and the repository), so the foot wraps where the real foot
 * wraps. It is inert: no focus, and no screen reader reads it.
 */
function PickBar({
  children,
  shrink = true,
}: {
  children: ReactNode
  shrink?: boolean
}) {
  return (
    <PromptInputButton
      size="pick"
      render={<span />}
      nativeButton={false}
      tabIndex={-1}
      inert
      aria-hidden
      className={cn("relative text-transparent", shrink && "min-w-0 shrink")}
    >
      {children}
      <Chevron />
      <Skeleton className="absolute inset-0" />
    </PromptInputButton>
  )
}

/**
 * A bar in the shape of a fixed label of the foot ("No repository", a fixed
 * repository, the effort with Auto), as PickBar is for a picker.
 */
function LabelBar({
  children,
  shrink = true,
}: {
  children: ReactNode
  shrink?: boolean
}) {
  return (
    <span
      inert
      aria-hidden
      className={cn(
        fixedLabel,
        // The addon of the real foot sets the weight that the label takes.
        "relative font-medium text-transparent",
        !shrink && "shrink-0",
      )}
    >
      {children}
      <Skeleton className="absolute inset-0" />
    </span>
  )
}

/** The bars of the foot in the shape of its faces: the tools, then the options. */
function faceBars(faces: FootFaces): {
  tools: ReactNode[]
  options: ReactNode[]
} {
  const { repository, effort } = faces
  const tools = [
    <PickBar key="agent">
      <BotIcon />
      <span className={monoName}>{faces.agent}</span>
    </PickBar>,
    repository.kind === "pick" ? (
      <PickBar key="repository">
        <FolderGit2Icon />
        {repository.name === null ? (
          <span className="truncate">Select repository</span>
        ) : (
          <span className={monoName}>{repository.name}</span>
        )}
      </PickBar>
    ) : repository.kind === "fixed" ? (
      <LabelBar key="repository">
        <FolderGit2Icon />
        <span className={monoName}>{repository.name}</span>
      </LabelBar>
    ) : (
      <LabelBar key="repository" shrink={false}>
        <FolderXIcon />
        No repository
      </LabelBar>
    ),
  ]
  const options = [
    <PickBar key="model" shrink={false}>
      {faces.model}
    </PickBar>,
  ]
  if (effort !== null) {
    options.push(
      effort.fixed ? (
        <LabelBar key="effort">{effort.label}</LabelBar>
      ) : (
        <PickBar key="effort" shrink={false}>
          {effort.label}
        </PickBar>
      ),
    )
  }
  return { tools, options }
}

/**
 * The box of the composer while its page loads, in the shape of
 * ComposerShell (components/chat/composer.tsx) at each width, so the page
 * does not move when the composer comes. The field holds the placeholder of
 * the page as clear text, so it wraps to as many lines as the real one. The
 * foot bars have the widths of the real controls, and the groups wrap as the
 * real ones do: the tools beside the plus, then the options and Send.
 */
function ComposerSkeleton({
  placeholder,
  field,
  tools,
  options,
}: {
  placeholder: string
  /** The classes of the field, as the composer gives them. */
  field?: string
  /** The bars of the tools after the plus, each with its key. */
  tools: readonly ReactNode[]
  /** The bars of the options before Send, each with its key. */
  options: readonly ReactNode[]
}) {
  const plus = <FootBar bar="w-7 rounded-md" />
  return (
    <div
      data-slot="composer-skeleton"
      className="flex flex-col rounded-3xl border bg-card"
    >
      <div
        aria-hidden
        className={cn(
          "relative min-h-12 px-4 pt-3.5 pb-1 text-base leading-6 break-words whitespace-pre-wrap text-transparent select-none pointer-fine:md:text-sm",
          field,
        )}
      >
        {placeholder}
        <Skeleton className="absolute top-5 left-4 h-3 w-48 max-w-[calc(100%-2rem)]" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 px-2.5 pt-1.5 pb-2.5">
        <div className="relative flex min-h-8 min-w-0 items-center gap-1">
          {tools.length === 0 ? (
            plus
          ) : (
            <>
              <span className="absolute top-0 left-0 flex h-8 items-center">
                {plus}
              </span>
              <div className="flex min-h-8 min-w-7 flex-wrap items-center gap-1 [&>:first-child]:ml-8">
                {tools}
              </div>
            </>
          )}
        </div>
        <div className="ml-auto flex min-h-8 min-w-0 flex-wrap items-center justify-end-safe gap-1">
          {options}
          <FootBar bar="ml-1 w-7 rounded-full" />
        </div>
      </div>
    </div>
  )
}

/**
 * The bars of the new thread foot on a first visit, when no faces are kept:
 * the agent picker, which shrinks as the real one does, the repository
 * label, which never shrinks, then the model and effort pickers.
 */
const NEW_THREAD_BARS = {
  tools: [
    <FootBar key="agent" bar="w-29 min-w-0 shrink rounded-md" />,
    <FootBar key="repository" bar="w-28 shrink-0 rounded-md" />,
  ],
  options: [
    <FootBar key="model" bar="w-22 rounded-md" />,
    <FootBar key="effort" bar="w-20 rounded-md" />,
  ],
}

/**
 * The new thread page while the agents load: the hero, the box of the
 * composer with its foot, and one row of chips. The foot draws the faces
 * that the composer had at rest on the last visit, at their real widths.
 * While the page waits for the repository list, `agent` is the agent that
 * the composer opens on: the foot then draws its faces, with the repository
 * of its last run from the runs that the loader read, so a long name wraps
 * the foot here as it does in the real composer.
 */
export function NewThreadSkeleton({
  agent,
  url,
}: {
  agent?: StartAgent
  /** The agent of the URL. */
  url: string | undefined
}) {
  const client = useQueryClient()
  const wanted = useWantedDefaults()
  let faces: FootFaces | null
  if (agent === undefined) {
    // The agents are not in yet on a cold load, so a kept agent that the
    // service removed still draws.
    const agents = client.getQueryData(agentsQuery.queryKey)?.agents
    faces = keptFootFaces(
      recall(COMPOSER_FOOT),
      footKey(url, wanted),
      agents === undefined
        ? undefined
        : textAgents(agents).map((entry) => entry.id),
    )
  } else {
    const runs = client.getQueryData(recentQuery(agent.id).queryKey)?.runs ?? []
    // A repository that the last list did not have draws as no pick.
    const repository = expectedRepository(agent.id, lastRepository(runs))
    faces = footFaces(agent, wanted, repository)
  }
  const { tools, options } = faces === null ? NEW_THREAD_BARS : faceBars(faces)
  return (
    <div
      data-screen="new-thread"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="New thread" />
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-hidden px-6 pt-6 pb-16">
        <div className={newThreadColumn}>
          <NewThreadHero />
          {/* The placeholder of an agent that takes text. The box grows to
              the remembered height, with its foot at the bottom. */}
          <div
            ref={keepComposerHeight}
            className="flex flex-col *:grow *:justify-between"
          >
            <ComposerSkeleton
              placeholder="Ask an agent to do something"
              tools={tools}
              options={options}
            />
          </div>
          <RunNowSkeleton />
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
      <Skeleton className="ml-auto h-10 w-48 max-w-full rounded-2xl" />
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

/** The model and effort menu of a run, 147px wide and 32px high. */
const RUN_OPTIONS = ["h-8 w-[9.1875rem] rounded-md"]

/** The run composer of a skeleton that knows nothing of its run: the short
 *  steer field with no Skills button. */
const NO_ROW_COMPOSER = {
  placeholder: composerPlaceholder("steer", false),
  skills: false,
}

/** The field of the run skeleton: the height of the run field, which holds
 *  its longest placeholder in the font of the page. A fallback font before
 *  the swap does not wrap it to one more line. */
const RUN_SKELETON_FIELD = cn(
  RUN_FIELD,
  "max-h-12 overflow-hidden max-[20.9375rem]:max-h-16.5 max-[12.6875rem]:max-h-22.5",
)

/**
 * The run view while the run row and the first frames of its stream load.
 * It draws the page of the last visit of `faceKey` (kept-face.ts): the
 * composer or none, and the heights of the header row and the composer. A
 * skeleton that follows another of the same load keeps the face that the
 * first drew, so the Skills button changes with the page. Only the row
 * tells if the page has a composer, so with the row, that comes from it.
 */
export function RunSkeleton({
  faceKey,
  row,
}: {
  /** The key of the load: the run, or the thread with threadFaceKey. Each
   *  skeleton of one load gets the same key. */
  faceKey?: string
  /** The face that the run row tells, once it is in. */
  row?: DrawnFace
}) {
  const kept = keptRunFace(faceKey)
  const known = row ?? kept ?? NO_ROW_COMPOSER
  const drawn = drawnFace(faceKey) ?? {
    composer: kept?.composer ?? true,
    placeholder: known.placeholder,
    skills: known.skills,
  }
  const face = row === undefined ? drawn : { ...drawn, composer: row.composer }
  useDrawnFace(faceKey, face)
  // The kept heights hold at the width they were kept at.
  const keepHeader = (el: HTMLElement | null) => {
    const box = kept?.header
    if (el && box && box.width === el.clientWidth) {
      el.style.minHeight = `${box.height}px`
    }
  }
  const keepComposer = (el: HTMLElement | null) => {
    const box = kept?.box
    if (el && box && box.width === el.clientWidth) {
      el.style.height = `${box.height}px`
    }
  }
  // The shape of the run screen: the header, the chat and the composer.
  return (
    <div data-screen="run" aria-busy className="flex h-full min-h-0 flex-col">
      {/* The header row of the run page: the title line and the facts. */}
      <header className="shrink-0 border-b px-4 md:px-5">
        <div
          ref={keepHeader}
          className="mx-auto flex w-full max-w-3xl items-start gap-2 pt-2.5 pb-2"
        >
          <div className="-my-0.5 -ml-1.5 md:hidden">
            <SidebarButton />
          </div>
          <div className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
            <Skeleton className="size-4 rounded-full" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="flex h-6 items-center">
              <Skeleton className="h-3.5 w-48 max-w-full" />
            </span>
            <span className="mt-0.5 flex h-5 items-center">
              <Skeleton className="h-3 w-64 max-w-full" />
            </span>
          </div>
          {/* A run with a workspace shows the chip of its sandbox. */}
          {face.skills && (
            <div className="flex shrink-0 items-center pt-0.5">
              <Skeleton className="h-6 w-16 rounded-md" />
            </div>
          )}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-hidden px-4 md:px-5">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pt-[1.375rem] pb-5">
          <RunTranscriptSkeleton />
          <Skeleton className="h-[3.75rem] w-full max-w-lg rounded-xl" />
        </div>
      </div>
      {face.composer && (
        <div
          data-slot="composer-area"
          className="shrink-0 px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-5"
        >
          {/* The composer of the run: the field with its placeholder, the
              plus, the Skills button when the run has skills, and the model
              and effort menu. The model name of the run can wrap the foot,
              so the box takes the height that it had on the last visit. */}
          <div
            ref={keepComposer}
            className="mx-auto w-full max-w-3xl *:h-full *:overflow-hidden"
          >
            <ComposerSkeleton
              placeholder={face.placeholder}
              field={RUN_SKELETON_FIELD}
              tools={
                face.skills
                  ? [
                      // The real button is 32px, 4px wider than the plus.
                      <div key="skills" data-slot="composer-skills">
                        <FootBar bar="size-8 rounded-lg" />
                      </div>,
                    ]
                  : []
              }
              options={RUN_OPTIONS.map((bar) => (
                <FootBar key={bar} bar={bar} />
              ))}
            />
          </div>
        </div>
      )}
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
