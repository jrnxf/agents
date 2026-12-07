import { Link, useNavigate } from "@tanstack/react-router"
import {
  ChevronDownIcon,
  ExternalLinkIcon,
  PowerOffIcon,
  RotateCcwIcon,
  SkipForwardIcon,
  WrenchIcon,
} from "lucide-react"
// The run feed (spec 7): the counts that filter it, then the entries by day.
// The service builds the entries. This file only draws them, so the agent
// page and a screen of all agents can share it.
import * as React from "react"

import { failureView } from "@/api/failure"
import {
  feedChips,
  feedDays,
  feedSummary,
  toFeedItems,
  type FeedItem,
} from "@/api/feed-view"
import { useRetryRun } from "@/api/queries"
import {
  liveDur,
  localDay,
  type ResultLink,
  type Run,
  type RunStatus,
} from "@/api/view"
import { useOptionalHandoffDialog } from "@/app/handoff-dialog-state"
import { CodeSpans } from "@/components/run/code-spans"
import { levelLabel, ResultIcon, StatusIcon } from "@/components/run/status"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type {
  ApiFeedCounts,
  ApiFeedEntry,
  ApiFeedFilter,
  ApiRun,
} from "@platform/http/api-types"
import type {
  InfiniteData,
  UseSuspenseInfiniteQueryResult,
} from "@tanstack/react-query"

export type RunsFeedProps = {
  /** The entries under the filter, newest first. */
  items: FeedItem[]
  /** The counts over all runs. They do not change with the filter. */
  counts: ApiFeedCounts
  filter: ApiFeedFilter
  onFilter: (filter: ApiFeedFilter) => void
  /** True while the entries of a new filter load. The old ones stay, dimmed. */
  pending?: boolean
  /** The parts of the line at the right of the counts: the median, the cost. */
  summary?: string[]
  /** Controls in the row of the counts, such as the menus of a screen. */
  controls?: React.ReactNode
  /** Shows the agent of each entry, for a feed of several agents. */
  agentColumn?: boolean
  /** The message of a feed with no run at all. */
  empty?: string
  /** A control under the entries, such as "Load older runs". */
  footer?: React.ReactNode
  className?: string
}

/** The state of a run in words, for a screen reader. */
const stateWord: Record<RunStatus, string> = {
  running: "Running",
  waiting: "Waiting for approval",
  failed: "Fail",
  succeeded: "Success",
  cancelled: "Cancelled",
  scheduled: "Queued",
}

/** The icon of a count. The count of all runs has none. */
const chipStatus: Partial<Record<ApiFeedFilter, RunStatus>> = {
  succeeded: "succeeded",
  failed: "failed",
  waiting: "waiting",
  running: "running",
  queued: "scheduled",
  cancelled: "cancelled",
}

const focusRing = "outline-none focus-visible:ring-3 focus-visible:ring-ring/50"

const Sep = () => <span className="mx-1.5 text-muted-foreground/50">·</span>

/* ------------------------------------------------------------------
   The counts above the feed. Each count filters the feed.
------------------------------------------------------------------ */

// The row of the counts. With controls, the counts and the controls are two
// groups, so a narrow row breaks between them and not inside the controls.
const countsRow = "flex min-h-7 flex-wrap items-center gap-1.5"
const countsGroup = "flex flex-wrap items-center gap-1.5"
const countsRowOf = (controls: React.ReactNode) =>
  cn(countsRow, controls && "gap-x-5")
// A narrow feed keeps the counts in one row that scrolls sideways, so they do
// not wrap into two short lines.
const chipsGroup =
  "flex items-center gap-1.5 @max-lg/feed:no-scrollbar @max-lg/feed:min-w-0 @max-lg/feed:basis-full @max-lg/feed:scroll-fade-x @max-lg/feed:overflow-x-auto @lg/feed:flex-wrap"
// The summary stands at the right of the counts. With controls the row is
// too full for it in a feed under 74rem, so it has its own line there. The
// line does not depend on the counts, so the skeleton can hold its place.
const summaryLook =
  "text-xs leading-5 whitespace-nowrap text-muted-foreground num"
const summaryBeside = "@lg/feed:ml-auto @max-lg/feed:basis-full"
const summaryUnder =
  "min-h-5 basis-full text-right @[74rem]/feed:ml-auto @[74rem]/feed:basis-auto"

function Counts({
  counts,
  filter,
  onFilter,
  summary = [],
  controls,
}: Pick<
  RunsFeedProps,
  "counts" | "filter" | "onFilter" | "summary" | "controls"
>) {
  return (
    <div data-slot="runs-counts" className={countsRowOf(controls)}>
      <div className={chipsGroup}>
        {feedChips(counts, filter).map((chip) => {
          const status = chipStatus[chip.filter]
          return (
            <button
              key={chip.filter}
              type="button"
              data-filter={chip.filter}
              aria-pressed={filter === chip.filter}
              // A second click on the active count shows all runs again.
              onClick={() =>
                onFilter(filter === chip.filter ? "all" : chip.filter)
              }
              className={cn(
                "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap text-muted-foreground hover:bg-muted/60 hover:text-foreground aria-pressed:border-foreground/40 aria-pressed:bg-selected aria-pressed:text-foreground",
                focusRing,
              )}
            >
              {status && <StatusIcon status={status} className="size-3.5" />}
              {chip.filter === "missed" && (
                <PowerOffIcon aria-hidden className="size-3.5" />
              )}
              <span className="font-medium text-foreground num">
                {chip.count}
              </span>
              {chip.label}
            </button>
          )
        })}
      </div>
      {controls && (
        <div data-slot="runs-controls" className={countsGroup}>
          {controls}
        </div>
      )}
      {(summary.length > 0 || controls) && (
        <span
          data-slot="runs-summary"
          className={cn(summaryLook, controls ? summaryUnder : summaryBeside)}
        >
          {summary.map((part, index) => (
            <React.Fragment key={part}>
              {index > 0 && <Sep />}
              {part}
            </React.Fragment>
          ))}
        </span>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------
   The feed: one card for each day, one line for each run. A failed run
   and a waiting run say under their line what to do next.
------------------------------------------------------------------ */

// Time, mark, then the line. A wide feed adds the duration and the cost, and
// the agent for a feed of several agents. A narrow feed stacks the time over
// the mark in one thin column, puts the tag over the text, and the rest in a
// last line under the text.
const rowCols =
  "grid grid-cols-[2.375rem_minmax(0,1fr)] gap-x-2.5 @lg/feed:grid-cols-[2.75rem_1rem_minmax(0,1fr)_4.5rem_3.25rem]"
const rowColsAgent =
  "@lg/feed:grid-cols-[2.75rem_1rem_6.5rem_minmax(0,1fr)_4.5rem_3.25rem]"
const rowBase = "items-start px-3 py-2 text-[0.8125rem] leading-5"
// The time and the mark: one column in a narrow feed, two in a wide one.
const leftCell = "flex flex-col items-center @lg/feed:contents"
const timeCell =
  "text-xs leading-5 text-muted-foreground num @lg/feed:text-right"
const markCell = "flex h-5 items-center justify-center"
const numberCell =
  "hidden text-right text-xs leading-5 text-muted-foreground num @lg/feed:block"
// What a failed or a waiting run says under its line starts under the text:
// the padding, the time, the mark and their two gaps.
const underIndent =
  "pr-3 pb-2.5 pl-[calc(0.75rem+2.375rem+0.625rem)] @lg/feed:pl-[calc(0.75rem+2.75rem+1rem+1.25rem)]"

function rowClass(agentColumn: boolean | undefined) {
  return cn(rowCols, agentColumn && rowColsAgent, rowBase)
}

/** The agent of an entry, as a column. A narrow feed shows it in the text. */
function AgentCell({ agent }: { agent: string }) {
  return (
    <span className="hidden truncate font-mono text-xs leading-5 font-medium @lg/feed:block">
      {agent}
    </span>
  )
}

/**
 * The duration of a run. A run that has not ended counts up each second, and
 * only its own text redraws on the tick. Other runs have no timer.
 */
function Duration({ run }: { run: Run }) {
  return run.liveSince === null ? (
    run.dur
  ) : (
    <LiveDuration since={run.liveSince} />
  )
}

function LiveDuration({ since }: { since: number }) {
  return liveDur(since, useNow())
}

/** The state of a run that is not done, as the tag of its line. */
const stateTag: Partial<Record<RunStatus, string>> = {
  running: "running",
  waiting: "waiting",
  cancelled: "cancelled",
  scheduled: "queued",
}
const tagTone: Partial<Record<RunStatus, string>> = {
  running: "border-live/40 text-live",
  waiting: "border-attn/40 text-attn",
  failed: "border-destructive/40 text-destructive",
}

/**
 * A short word in front of the text. The label of the result for a done run,
 * the state for a run that is not done. The labels are the words of each
 * agent, so they all have one grey look.
 */
function Tag({
  children,
  status,
}: {
  children: React.ReactNode
  status?: RunStatus
}) {
  return (
    <span
      data-feed-tag
      className={cn(
        "mt-px shrink-0 rounded-md border px-1.5 text-[0.6875rem] leading-[1.125rem] whitespace-nowrap text-muted-foreground",
        status && tagTone[status],
      )}
    >
      {children}
    </span>
  )
}

/** The words of a result, for a screen reader: "Success, worth a look". */
function resultWords(run: Run): string {
  const found = run.status === "succeeded" ? run.level : null
  return found === "warn" || found === "alert"
    ? `${stateWord[run.status]}, ${levelLabel[found].toLowerCase()}`
    : stateWord[run.status]
}

/** The tag of a run: its label, its state, or why a retry cannot help. */
function runTag(run: Run): { text: string; status?: RunStatus } | null {
  if (run.status === "failed") {
    // The kind of a failure that a retry from the step cannot fix, so the
    // line says why the run offers only a new start.
    const failure =
      run.fail?.kind == null ? null : failureView({ ...run.fail, detail: null })
    return failure !== null && !failure.fromStep
      ? { text: failure.label, status: "failed" }
      : null
  }
  if (run.status === "succeeded") return run.label ? { text: run.label } : null
  const text = stateTag[run.status]
  return text ? { text, status: run.status } : null
}

/**
 * The text of an entry. A wide feed has one line: the tag, the text, then
 * the aside and the number in grey. A narrow feed puts the tag over the text,
 * and the aside, the number and the rest in a last line.
 */
function EntryText({
  tag,
  text,
  tone,
  aside,
  n,
  agent,
  more,
}: {
  tag?: React.ReactNode
  text: React.ReactNode
  tone?: string
  /** The title of the run, or the reason of a queued or a missed entry. */
  aside?: string
  n?: number
  /** The agent, for a feed of several agents. A narrow feed shows it by the tag. */
  agent?: string
  /** The parts of the second line of a narrow feed, after the aside. */
  more?: React.ReactNode[]
}) {
  const under = [
    ...(n === undefined
      ? []
      : [
          <span key="n" className="font-mono">
            #{n}
          </span>,
        ]),
    ...(more ?? []),
  ]
  return (
    <span className="block min-w-0">
      <span className="flex min-w-0 items-start gap-1.5 @max-lg/feed:flex-col @max-lg/feed:gap-0.5">
        {/* A narrow feed puts the agent by the tag, where the line has room. */}
        <span className="contents @max-lg/feed:flex @max-lg/feed:min-w-0 @max-lg/feed:items-center @max-lg/feed:gap-1.5 @max-lg/feed:empty:hidden">
          {tag}
          {agent && (
            <span className="min-w-0 truncate font-mono text-xs leading-5 text-muted-foreground @lg/feed:hidden">
              {agent}
            </span>
          )}
        </span>
        {/* A narrow feed gives the text up to three lines, as it matters most. */}
        <span
          className={cn(
            "min-w-0 truncate @max-lg/feed:line-clamp-3 @max-lg/feed:wrap-anywhere @max-lg/feed:whitespace-normal",
            tone,
          )}
        >
          {text}
        </span>
        {aside && (
          <span className="hidden min-w-0 shrink-[4] truncate text-muted-foreground @lg/feed:inline">
            {aside}
          </span>
        )}
        {n !== undefined && (
          <span className="hidden shrink-0 font-mono text-xs leading-5 text-muted-foreground/70 @lg/feed:inline">
            #{n}
          </span>
        )}
      </span>
      {(aside || under.length > 0) && (
        // The aside gives way first, so the number and the duration always show.
        <span className="flex min-w-0 text-xs leading-5 text-muted-foreground num @lg/feed:hidden">
          {aside && <span className="min-w-0 truncate">{aside}</span>}
          <span className="shrink-0 whitespace-nowrap">
            {under.map((part, index) => (
              <React.Fragment key={index}>
                {(index > 0 || aside) && <Sep />}
                {part}
              </React.Fragment>
            ))}
          </span>
        </span>
      )}
    </span>
  )
}

// An entry is a box, and the link to the run covers it. So the chip of a
// result can sit above the cover as a second link, and a failed run can hold
// its retry button under the line.
const coverLink =
  "block min-w-0 flex-1 outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"

/** The link of a result as a small chip, so the entry stays one line high. */
function ResultChip({ link }: { link: ResultLink }) {
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noreferrer"
      data-result-link
      className={cn(
        "relative z-10 inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border bg-background px-2 text-xs font-medium whitespace-nowrap hover:bg-muted @max-lg/feed:-my-0.5 @max-lg/feed:size-6 @max-lg/feed:justify-center @max-lg/feed:rounded-md @max-lg/feed:border-0 @max-lg/feed:bg-transparent @max-lg/feed:px-0",
        focusRing,
      )}
    >
      <span className="@max-lg/feed:sr-only">{link.chip}</span>
      <ExternalLinkIcon
        aria-hidden
        className="size-3 text-muted-foreground @max-lg/feed:size-3.5"
      />
      <span className="sr-only">, opens in a new tab</span>
    </a>
  )
}

/**
 * The hand-off of a passed run as a small chip, beside the chip of its result
 * (M4 6.14). It opens the start form of its target agent, which can be the
 * agent itself, filled in.
 */
function HandoffChip({ run }: { run: Run }) {
  const dialog = useOptionalHandoffDialog()
  if (dialog === null || run.handoff === undefined) return null
  const { handoff } = run
  return (
    <button
      type="button"
      data-handoff={handoff.agentId}
      onClick={() =>
        dialog.open({
          from: { runId: run.id, agentId: run.agent, number: run.n },
          handoff,
        })
      }
      className={cn(
        "relative z-10 inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border bg-background px-2 text-xs font-medium whitespace-nowrap hover:bg-muted @max-lg/feed:-my-0.5 @max-lg/feed:size-6 @max-lg/feed:justify-center @max-lg/feed:rounded-md @max-lg/feed:border-0 @max-lg/feed:bg-transparent @max-lg/feed:px-0",
        focusRing,
      )}
    >
      <WrenchIcon
        aria-hidden
        className="size-3 text-muted-foreground @max-lg/feed:size-3.5"
      />
      <span className="@max-lg/feed:sr-only">{handoff.label}</span>
    </button>
  )
}

function RunRow({
  time,
  run,
  agentColumn,
  note,
}: {
  time: string
  run: Run
  agentColumn?: boolean
  /** Replaces the title, for example the reason of a queued run. */
  note?: string
}) {
  // A queued run has no duration and no cost yet.
  const started = run.status !== "scheduled"
  // A run with no result sentence shows its title as the result.
  const aside = note ?? (run.title === run.summary ? undefined : run.title)
  const tag = runTag(run)
  return (
    <div className={cn(rowClass(agentColumn), "relative hover:bg-muted/60")}>
      <span className={leftCell}>
        <span className={timeCell}>{time}</span>
        {/* A warn or an alert result shows its own mark, else the state. */}
        <span className={markCell}>
          <ResultIcon
            status={run.status}
            level={run.level}
            className="size-3.5"
          />
        </span>
      </span>
      {agentColumn && <AgentCell agent={run.agent} />}
      <span className="flex min-w-0 items-start gap-2">
        <Link
          to="/runs/$runId"
          params={{ runId: run.id }}
          data-run={run.id}
          className={coverLink}
        >
          <span className="sr-only">
            {resultWords(run)}, run #{run.n}:
          </span>
          <EntryText
            tag={tag && <Tag status={tag.status}>{tag.text}</Tag>}
            text={<CodeSpans text={run.summary} />}
            tone={run.status === "failed" ? "text-destructive" : undefined}
            aside={aside}
            n={run.n}
            {...(agentColumn ? { agent: run.agent } : {})}
            more={
              started ? [<Duration key="duration" run={run} />, run.cost] : []
            }
          />
        </Link>
        <HandoffChip run={run} />
        {run.link && <ResultChip link={run.link} />}
      </span>
      <span className={numberCell}>
        {started ? <Duration run={run} /> : ""}
      </span>
      <span className={numberCell}>{started ? run.cost : ""}</span>
    </div>
  )
}

/** The failed step of a failed run, with the one retry that can pass. */
function FailedBox({ run }: { run: Run }) {
  const navigate = useNavigate()
  const retry = useRetryRun(run.id)
  const step = run.fail?.step ?? null
  const message = run.fail?.message ?? ""
  const view = failureView({
    kind: run.fail?.kind ?? null,
    message,
    detail: null,
    step,
    ...(run.fail?.copy ? { copy: run.fail.copy } : {}),
  })
  const from = view.fromStep && step !== null ? "step" : "start"
  // The line of the entry shows the message when the run has no result
  // sentence, or when the message is the text of the model. The box then says
  // what a retry does.
  const repeats =
    message === "" || message === run.summary || Boolean(view.said)
  let text: React.ReactNode
  if (!repeats) {
    text =
      step === null ? (
        message
      ) : (
        <>
          <span className="text-foreground">Step {step}</span> {message}
        </>
      )
  } else if (view.fromStep) {
    text = `The run stopped at step ${step}. ${view.short}`
  } else if (step === null && view.said === null) {
    text = "The run failed before its first step."
  } else {
    text = view.short
  }
  return (
    <div
      data-feed-open="failed"
      className={cn(
        underIndent,
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs leading-5",
      )}
    >
      <span className="min-w-0 flex-1 basis-56 text-muted-foreground">
        {text}
      </span>
      <Button
        size="xs"
        variant="outline"
        disabled={retry.isPending}
        onClick={() =>
          retry.mutate(
            { from },
            {
              onSuccess: ({ run: next }) =>
                void navigate({
                  to: "/runs/$runId",
                  params: { runId: next.id },
                }),
            },
          )
        }
      >
        <RotateCcwIcon />
        {from === "start" ? "Retry from the start" : `Retry from step ${step}`}
      </Button>
      {retry.isError && (
        <p role="alert" className="basis-full text-destructive">
          {retry.error.message}
        </p>
      )}
    </div>
  )
}

function WaitingBox({ run }: { run: Run }) {
  return (
    <div
      data-feed-open="waiting"
      className={cn(
        underIndent,
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs leading-5",
      )}
    >
      <span className="min-w-0 flex-1 basis-56 text-muted-foreground">
        The run waits for your answer. It uses no tokens while it waits.
      </span>
      <Link
        to="/runs/$runId"
        params={{ runId: run.id }}
        className={buttonVariants({ size: "xs" })}
      >
        Review
      </Link>
    </div>
  )
}

function Entry({
  item,
  agentColumn,
}: {
  item: FeedItem
  agentColumn?: boolean
}) {
  switch (item.kind) {
    case "run":
      return (
        <li
          data-feed-entry={item.run.id}
          data-state={item.run.status}
          className={cn(item.run.status === "failed" && "bg-destructive/5")}
        >
          <RunRow time={item.time} run={item.run} agentColumn={agentColumn} />
          {item.run.status === "failed" && <FailedBox run={item.run} />}
          {item.run.status === "waiting" && <WaitingBox run={item.run} />}
        </li>
      )
    case "queued":
      return (
        <li data-feed-queued={item.run.id}>
          <RunRow
            time={item.time}
            run={item.run}
            agentColumn={agentColumn}
            note={item.reason}
          />
        </li>
      )
    case "missed": {
      const Icon = item.cause === "skipped" ? SkipForwardIcon : PowerOffIcon
      return (
        <li
          data-feed-missed={item.key}
          data-cause={item.cause}
          className={rowClass(agentColumn)}
        >
          <span className={leftCell}>
            <span className={timeCell}>{item.time}</span>
            <span className={markCell}>
              <Icon aria-hidden className="size-3.5 text-muted-foreground" />
            </span>
          </span>
          {agentColumn && <AgentCell agent={item.agent} />}
          <EntryText
            text={item.title}
            aside={item.reason}
            {...(agentColumn ? { agent: item.agent } : {})}
          />
        </li>
      )
    }
  }
}

const dayHead =
  "flex items-baseline gap-3 px-3 pb-1.5 text-xs leading-5 text-muted-foreground"
const dayCard = "divide-y overflow-hidden rounded-xl border bg-card"

/**
 * The counts, then the feed. The feed is as tall as its days. In a parent
 * with a fixed height it scrolls when the days are taller.
 */
export function RunsFeed({
  items,
  counts,
  filter,
  onFilter,
  pending = false,
  summary,
  controls,
  agentColumn,
  empty = "No run yet.",
  footer,
  className,
}: RunsFeedProps) {
  // The day heads move on when the day does.
  const today = localDay(new Date(useMinute()))
  const days = React.useMemo(() => feedDays(items, today), [items, today])
  const none = counts.all === 0 && counts.missed === 0
  return (
    <div
      data-slot="runs-feed"
      className={cn(
        "@container/feed flex max-h-full min-h-0 flex-col",
        className,
      )}
    >
      <div className="shrink-0">
        <Counts
          counts={counts}
          filter={filter}
          onFilter={onFilter}
          summary={summary}
          controls={controls}
        />
      </div>
      <div
        data-slot="runs-feed-card"
        aria-busy={pending || undefined}
        className="mt-3 min-h-0 overflow-y-auto"
      >
        {items.length === 0 ? (
          <p
            data-slot="runs-feed-empty"
            className="rounded-xl border px-3.5 py-5 text-[0.8125rem] leading-5 text-muted-foreground"
          >
            {none ? empty : pending ? " " : "No run matches this filter."}
          </p>
        ) : (
          <div
            className={cn(
              "flex flex-col gap-4 transition-opacity",
              pending && "opacity-60",
            )}
          >
            {days.map((day) => (
              <section key={day.day} aria-label={day.head}>
                <h3 className={dayHead}>
                  <span className="font-medium">{day.head}</span>
                  {day.sum && <span className="ml-auto num">{day.sum}</span>}
                </h3>
                <ul className={dayCard}>
                  {day.items.map((item) => (
                    <Entry
                      key={item.key}
                      item={item}
                      agentColumn={agentColumn}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        {footer && <div className="flex justify-center pt-3">{footer}</div>}
      </div>
    </div>
  )
}

type FeedPage = {
  runs: ApiRun[]
  feed: ApiFeedEntry[]
  counts: ApiFeedCounts
}

/**
 * The feed of a query with its filter, its summary and its "Load older runs"
 * button. The agent page and the Runs screen both use it. `useFeed` is a
 * hook: it gives the pages of the filter that the panel shows. The feed of a
 * new filter loads behind the old one, so a click on a count never swaps the
 * feed for a skeleton.
 */
export function FeedPanel<Page extends FeedPage>({
  useFeed,
  pending = false,
  ...props
}: {
  useFeed: (
    filter: ApiFeedFilter,
  ) => UseSuspenseInfiniteQueryResult<InfiniteData<Page>>
  /** True while the parent holds a change that the feed has not caught up. */
  pending?: boolean
} & Pick<RunsFeedProps, "agentColumn" | "empty" | "controls" | "className">) {
  const [filter, setFilter] = React.useState<ApiFeedFilter>("all")
  const shown = React.useDeferredValue(filter)
  // oxlint-disable-next-line react/hooks -- each parent gives one hook that calls the same hooks on each render
  const feed = useFeed(shown)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed
  const { pages } = feed.data
  const items = React.useMemo(
    () => toFeedItems(pages.flatMap((page) => page.feed)),
    [pages],
  )
  const runs = React.useMemo(() => pages.flatMap((page) => page.runs), [pages])
  // Every page has the counts of all runs. The first page is the newest.
  const counts = pages[0]?.counts
  // The service cuts each page to the filter. A page of new runs can hold no
  // run of the filter while an older page does, so the older pages load.
  const seeks =
    shown !== "all" &&
    shown !== "missed" &&
    items.length === 0 &&
    (counts?.[shown] ?? 0) > 0 &&
    hasNextPage
  React.useEffect(() => {
    if (seeks && !isFetchingNextPage) void fetchNextPage()
  }, [seeks, isFetchingNextPage, fetchNextPage])

  if (counts === undefined) {
    return (
      <RunsFeedSkeleton
        controls={props.controls}
        agentColumn={props.agentColumn}
      />
    )
  }
  return (
    <RunsFeed
      {...props}
      items={items}
      counts={counts}
      filter={filter}
      onFilter={setFilter}
      pending={pending || filter !== shown || seeks}
      summary={feedSummary(runs, !hasNextPage)}
      footer={
        // The missed slots all come with the first page.
        hasNextPage && !seeks && shown !== "missed" ? (
          <Button
            variant="outline"
            size="sm"
            disabled={isFetchingNextPage}
            onClick={() => void fetchNextPage()}
          >
            {isFetchingNextPage ? (
              <Spinner aria-hidden />
            ) : (
              <ChevronDownIcon aria-hidden />
            )}
            Load older runs
          </Button>
        ) : undefined
      }
    />
  )
}

const SKELETON_ROWS = [
  ["w-3/5", "w-24"],
  ["w-2/5", "w-20"],
  ["w-1/2", "w-24"],
  ["w-2/5", "w-16"],
  ["w-3/5", "w-20"],
  ["w-1/3", "w-24"],
]

/**
 * The feed while its first page loads. It uses the grid and the paddings of
 * the real feed, so the rows do not move when the runs come.
 */
export function RunsFeedSkeleton({
  controls,
  agentColumn,
  className,
}: Pick<RunsFeedProps, "controls" | "agentColumn" | "className">) {
  return (
    <div
      data-slot="runs-feed-skeleton"
      aria-hidden
      className={cn(
        "@container/feed flex max-h-full min-h-0 flex-col",
        className,
      )}
    >
      <div className={cn(countsRowOf(controls), "shrink-0")}>
        <div className={chipsGroup}>
          {["w-16", "w-22", "w-20"].map((width) => (
            <Skeleton key={width} className={cn("h-7 rounded-full", width)} />
          ))}
        </div>
        {controls && <div className={countsGroup}>{controls}</div>}
        <span
          className={cn(
            "flex h-5 items-center justify-end",
            controls ? summaryUnder : summaryBeside,
          )}
        >
          <Skeleton className="h-3 w-44" />
        </span>
      </div>
      <div
        data-slot="runs-feed-skeleton-card"
        className="mt-3 min-h-0 overflow-hidden"
      >
        <div className={dayHead}>
          <span className="flex h-5 items-center">
            <Skeleton className="h-3 w-28" />
          </span>
          <span className="ml-auto flex h-5 items-center">
            <Skeleton className="h-3 w-20" />
          </span>
        </div>
        <div className={dayCard}>
          {SKELETON_ROWS.map(([text, agent], row) => (
            <div key={row} className={rowClass(agentColumn)}>
              <span className={leftCell}>
                <span className="flex h-5 items-center @lg/feed:justify-end">
                  <Skeleton className="h-3 w-8" />
                </span>
                <span className={markCell}>
                  <Skeleton className="size-2 rounded-full" />
                </span>
              </span>
              {agentColumn && (
                <span className="hidden h-5 items-center @lg/feed:flex">
                  <Skeleton className={cn("h-3", agent)} />
                </span>
              )}
              <span className="grid">
                <span className="flex h-5 items-center @lg/feed:hidden">
                  <Skeleton className="h-3.5 w-16 rounded-md" />
                </span>
                <span className="flex h-5 items-center">
                  <Skeleton className={cn("h-3.5", text)} />
                </span>
                <span className="flex h-5 items-center @lg/feed:hidden">
                  <Skeleton className="h-3 w-2/5" />
                </span>
              </span>
              <span className={cn(numberCell, "h-5")}>
                <Skeleton className="mt-1 ml-auto h-3 w-10" />
              </span>
              <span className={cn(numberCell, "h-5")}>
                <Skeleton className="mt-1 ml-auto h-3 w-9" />
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
