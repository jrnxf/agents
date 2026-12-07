import { Link, useNavigate } from "@tanstack/react-router"
import {
  ChevronDownIcon,
  ExternalLinkIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  PowerOffIcon,
  RotateCcwIcon,
  SkipForwardIcon,
  WrenchIcon,
} from "lucide-react"
// The thread feed (interactive session 5.1): the counts that filter it, then
// one row for each thread. "Needs you" and "Running" lead, then the other
// threads by day. A row that needs the owner holds its Review or Retry. The
// service builds the entries. This file only draws them, so the agent page
// and the Runs screen can share it.
import * as React from "react"

import { failureView } from "@/api/failure"
import {
  feedChips,
  feedSections,
  feedSummary,
  sinceLast,
  threadDuration,
  toFeedItems,
  toThreadItem,
  type FeedItem,
  type MissedItem,
  type ThreadItem,
} from "@/api/feed-view"
import { useRetryRun } from "@/api/queries"
import { localDay, type ResultLink, type Run, type RunStatus } from "@/api/view"
import { useOptionalHandoffDialog } from "@/app/handoff-dialog-state"
import { useLive } from "@/app/live-runs"
import { CodeSpans } from "@/components/run/code-spans"
import { levelLabel, ResultIcon, StatusIcon } from "@/components/run/status"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type {
  ApiThreadCounts,
  ApiThreadFilter,
  ApiThreadPullRequest,
  ThreadFeedResponse,
} from "@platform/http/api-types"
import type {
  InfiniteData,
  UseSuspenseInfiniteQueryResult,
} from "@tanstack/react-query"

export type RunsFeedProps = {
  /** The threads that need the owner, then the threads that run. */
  pinned: ThreadItem[]
  /** The entries under the filter, newest first, with no pinned thread. */
  items: FeedItem[]
  /** The counts over all threads. They do not change with the filter. */
  counts: ApiThreadCounts
  filter: ApiThreadFilter
  onFilter: (filter: ApiThreadFilter) => void
  /** True while the entries of a new filter load. The old ones stay, dimmed. */
  pending?: boolean
  /** The parts of the line under the counts: threads, runs and cost. */
  summary?: string[]
  /** Controls in the row of the counts, such as the menus of a screen. */
  controls?: React.ReactNode
  /** Shows the agent of each thread, for a feed of several agents. */
  agentColumn?: boolean
  /** The message of a feed with no thread at all. */
  empty?: string
  /** A control under the entries, such as "Load older threads". */
  footer?: React.ReactNode
  className?: string
}

/** The state of the newest run in a word, at the start of the second line. */
const stateWord: Record<RunStatus, string> = {
  running: "Running",
  waiting: "Waiting for approval",
  failed: "Failed",
  succeeded: "Passed",
  cancelled: "Cancelled",
  scheduled: "Queued",
}

const stateTone: Record<RunStatus, string> = {
  running: "text-live",
  waiting: "text-attn",
  failed: "text-destructive",
  succeeded: "",
  cancelled: "",
  scheduled: "",
}

/** The icon of a count. The count of all threads has none. */
const chipStatus: Partial<Record<ApiThreadFilter, RunStatus>> = {
  running: "running",
  failed: "failed",
  queued: "scheduled",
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
// The summary has its own line under the counts: at the right in a wide
// feed, at the left in a narrow one. It does not depend on the counts, so
// the skeleton can hold its place.
const summaryLine =
  "min-h-5 basis-full text-xs leading-5 whitespace-nowrap text-muted-foreground num @2xl/feed:text-right"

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
              // A second click on the active count shows all threads again.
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
      <span data-slot="runs-summary" className={summaryLine}>
        {summary.map((part, index) => (
          <React.Fragment key={part}>
            {index > 0 && <Sep />}
            {part}
          </React.Fragment>
        ))}
      </span>
    </div>
  )
}

/* ------------------------------------------------------------------
   The rows. A wide feed: the dot, the title over the state line, then the
   action with the pull request, the total time, the cost and the time since
   the last activity. A narrow feed: the dot, the title with the time since,
   the state line, then the agent, the runs, the cost, the pull request and
   the action in a third line.
------------------------------------------------------------------ */

const rowGrid =
  "grid grid-cols-[0.75rem_minmax(0,1fr)] items-center gap-x-2.5 px-3 py-2.25 text-ui leading-5 @2xl/feed:grid-cols-[0.875rem_minmax(0,1fr)_minmax(6rem,auto)_4rem_3.5rem_4rem] @2xl/feed:gap-x-3 @2xl/feed:px-3.5 @2xl/feed:py-1.75"
const dotCell = "flex h-5 items-center justify-center self-start"
const numberCell =
  "hidden text-right text-ui whitespace-nowrap text-muted-foreground num @2xl/feed:block"
const wideOnly = "hidden @2xl/feed:flex"
const narrowOnly = "@2xl/feed:hidden"

// The link to the thread covers the row. So a pull request, a result link
// and the action can sit above the cover as their own controls.
const coverLink =
  "min-w-0 truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"

const chipLook =
  "relative z-10 inline-flex h-5 shrink-0 items-center gap-1 rounded-full border bg-background px-1.75 text-xs whitespace-nowrap text-muted-foreground hover:bg-muted"

/** The pull request of a thread, with the state of its last GitHub read. */
function PullRequestPill({ pull }: { pull: ApiThreadPullRequest }) {
  const Icon =
    pull.state === "merged"
      ? GitMergeIcon
      : pull.state === "closed"
        ? GitPullRequestClosedIcon
        : GitPullRequestIcon
  return (
    <a
      href={pull.url}
      target="_blank"
      rel="noreferrer"
      data-pull-request={pull.number}
      data-pull-state={pull.state ?? "unknown"}
      className={cn(chipLook, focusRing)}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-3",
          pull.state === "open" && "text-pass",
          pull.state === "merged" && "text-merged",
        )}
      />
      <span className="font-mono">#{pull.number}</span>
      {pull.state && (
        <span
          className={cn(
            // A narrow row keeps the icon and the number only.
            "hidden @2xl/feed:inline",
            pull.state === "merged" && "text-merged",
          )}
        >
          {pull.state}
        </span>
      )}
      <span className="sr-only">, opens in a new tab</span>
    </a>
  )
}

/** A result link that is not the pull request of the thread. */
function ResultChip({ link }: { link: ResultLink }) {
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noreferrer"
      data-result-link
      className={cn(chipLook, focusRing)}
    >
      <ExternalLinkIcon aria-hidden className="size-3" />
      <span className="hidden @2xl/feed:inline">{link.chip}</span>
      <span className="sr-only @2xl/feed:hidden">{link.chip}</span>
      <span className="sr-only">, opens in a new tab</span>
    </a>
  )
}

/**
 * The hand-off of a passed run (M4 6.14). It opens the start form of its
 * target agent, which can be the agent itself, filled in.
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
      className={cn(chipLook, "text-foreground", focusRing)}
    >
      <WrenchIcon aria-hidden className="size-3 text-muted-foreground" />
      {handoff.label}
    </button>
  )
}

// The action: 24px high in a wide row, 32px in a narrow one. A row draws one
// of the two. Its hit area reaches past its edges, for a thumb.
type ActionSize = "xs" | "default"
const actionLook =
  "relative z-10 after:absolute after:-inset-x-0.5 after:-inset-y-1.5"

/** Retry of the newest run, from the failed step or from the start. */
function RetryButton({ item, size }: { item: ThreadItem; size: ActionSize }) {
  const navigate = useNavigate()
  const { run } = item
  const retry = useRetryRun(run.id)
  const step = run.fail?.step ?? null
  const view = failureView({
    kind: run.fail?.kind ?? null,
    message: run.fail?.message ?? "",
    detail: null,
    step,
    ...(run.fail?.copy ? { copy: run.fail.copy } : {}),
  })
  const from = view.fromStep && step !== null ? "step" : "start"
  const words =
    from === "start" ? "Retry from the start" : `Retry from step ${step}`
  return (
    <>
      <Button
        size={size}
        variant="outline"
        data-action="retry"
        title={words}
        aria-label={`${words}: ${item.title}`}
        disabled={retry.isPending}
        className={actionLook}
        onClick={() =>
          retry.mutate(
            { from },
            {
              onSuccess: () =>
                void navigate({
                  to: "/threads/$threadId",
                  params: { threadId: item.key },
                }),
            },
          )
        }
      >
        {retry.isPending ? <Spinner aria-hidden /> : <RotateCcwIcon />}
        Retry
      </Button>
      {retry.isError && (
        <span role="alert" className="sr-only">
          {retry.error.message}
        </span>
      )}
    </>
  )
}

function Action({ item, size }: { item: ThreadItem; size: ActionSize }) {
  if (item.run.status === "waiting") {
    return (
      <Link
        to="/threads/$threadId"
        params={{ threadId: item.key }}
        data-action="review"
        aria-label={`Review: ${item.title}`}
        className={cn(buttonVariants({ size }), actionLook)}
      >
        Review
      </Link>
    )
  }
  if (item.run.status === "failed") {
    return <RetryButton item={item} size={size} />
  }
  return null
}

/** The chips of a thread: the pull request, a hand-off, another result link. */
function Chips({ item }: { item: ThreadItem }) {
  const { run, pullRequest } = item
  const other =
    run.link && run.link.url !== pullRequest?.url ? run.link : undefined
  return (
    <>
      {run.status === "succeeded" && <HandoffChip run={run} />}
      {other && <ResultChip link={other} />}
      {pullRequest && <PullRequestPill pull={pullRequest} />}
    </>
  )
}

/** The total time of a thread. A live run counts up each second. */
function Duration({ item }: { item: ThreadItem }) {
  return item.run.liveSince === null ? (
    threadDuration(item, 0)
  ) : (
    <LiveDuration item={item} />
  )
}

function LiveDuration({ item }: { item: ThreadItem }) {
  return <span className="text-live">{threadDuration(item, useNow())}</span>
}

/** The words of a result, for a screen reader: "Passed, worth a look". */
function resultWords(run: Run): string {
  const found = run.status === "succeeded" ? run.level : null
  return found === "warn" || found === "alert"
    ? `${stateWord[run.status]}, ${levelLabel[found].toLowerCase()}`
    : stateWord[run.status]
}

/** The second line: the state in a word, then what the newest run says. */
function StateLine({ item, step }: { item: ThreadItem; step: number | null }) {
  const { run } = item
  let rest: React.ReactNode
  if (run.status === "running") {
    rest = (
      <>
        {step !== null && (
          <>
            <Sep />
            step {step}
          </>
        )}
        {/* A follow-up has the message of the owner as its title. */}
        {run.title !== item.title && (
          <>
            <Sep />
            <CodeSpans text={run.title} />
          </>
        )}
      </>
    )
  } else if (run.status === "scheduled") {
    rest = item.queuedReason && (
      <>
        <Sep />
        {item.queuedReason}
      </>
    )
  } else if (Boolean(run.label) || run.summary !== item.title) {
    // A run with no result yet has its title as its summary. The row shows
    // the thread title above it already.
    rest = (
      <>
        <Sep />
        {run.label && <span className="text-foreground">{run.label}: </span>}
        <CodeSpans text={run.summary} />
      </>
    )
  }
  return (
    <span
      data-slot="thread-state"
      className="block min-w-0 truncate text-xs text-muted-foreground"
    >
      <span className={stateTone[run.status]}>{resultWords(run)}</span>
      {rest}
    </span>
  )
}

function ThreadRow({
  item,
  agentColumn,
  step,
  nowMs,
}: {
  item: ThreadItem
  agentColumn?: boolean
  /** The step that runs now, from the live stream. */
  step: number | null
  /** The clock of the times since, which moves each minute. */
  nowMs: number
}) {
  const { run } = item
  const runs =
    item.runs > 1 ? (
      <>
        <Sep />
        {item.runs} runs
      </>
    ) : null
  const since = sinceLast(item, nowMs)
  return (
    <li
      data-thread={item.key}
      data-state={run.status}
      data-needs-you={item.needsYou || undefined}
      className={cn(
        "relative hover:bg-muted/60",
        run.status === "failed" && "bg-destructive/5 hover:bg-destructive/10",
      )}
    >
      <div className={rowGrid}>
        <span className={dotCell}>
          <ResultIcon
            status={run.status}
            level={run.level}
            className="size-3.5"
          />
        </span>
        <span className="block min-w-0">
          <span className="flex min-w-0 items-baseline gap-2">
            <Link
              to="/threads/$threadId"
              params={{ threadId: item.key }}
              className={coverLink}
            >
              <CodeSpans text={item.title} />
            </Link>
            {(agentColumn || runs) && (
              <span
                className={cn(
                  wideOnly,
                  "shrink-0 text-xs whitespace-nowrap text-muted-foreground",
                )}
              >
                {agentColumn && <span className="font-mono">{item.agent}</span>}
                {agentColumn ? runs : runs && <>{item.runs} runs</>}
              </span>
            )}
            <span
              className={cn(
                narrowOnly,
                "ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground num",
              )}
            >
              {since}
            </span>
          </span>
          <StateLine item={item} step={step} />
          {/* The third line of a narrow row. */}
          <span
            className={cn(
              narrowOnly,
              "mt-[3px] flex min-w-0 items-center gap-x-2 text-xs text-muted-foreground",
            )}
          >
            <span className="min-w-0 truncate num">
              {[
                agentColumn && (
                  <span key="agent" className="font-mono">
                    {item.agent}
                  </span>
                ),
                item.runs > 1 && `${item.runs} runs`,
                // A live thread shows its time, which counts up.
                run.liveSince !== null ? (
                  <Duration key="time" item={item} />
                ) : (
                  run.status !== "scheduled" && item.cost
                ),
              ]
                .filter(Boolean)
                .map((part, index) => (
                  <React.Fragment key={index}>
                    {index > 0 && <Sep />}
                    {part}
                  </React.Fragment>
                ))}
            </span>
            <Chips item={item} />
            <span className="ml-auto shrink-0">
              <Action item={item} size="default" />
            </span>
          </span>
        </span>
        <span className={cn(wideOnly, "items-center justify-end gap-1.5")}>
          <Action item={item} size="xs" />
          <Chips item={item} />
        </span>
        <span className={numberCell}>
          <Duration item={item} />
        </span>
        <span className={numberCell}>
          {run.status === "scheduled" ? "" : item.cost}
        </span>
        <span className={numberCell}>
          {since === "now" ? "now" : `${since} ago`}
        </span>
      </div>
    </li>
  )
}

function MissedRow({
  item,
  agentColumn,
}: {
  item: MissedItem
  agentColumn?: boolean
}) {
  const Icon = item.cause === "skipped" ? SkipForwardIcon : PowerOffIcon
  return (
    <li data-feed-missed={item.key} data-cause={item.cause}>
      <div className={rowGrid}>
        <span className={dotCell}>
          <Icon aria-hidden className="size-3.5 text-muted-foreground" />
        </span>
        <span className="block min-w-0">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 truncate font-medium">{item.title}</span>
            {agentColumn && (
              <span
                className={cn(
                  wideOnly,
                  "shrink-0 font-mono text-xs text-muted-foreground",
                )}
              >
                {item.agent}
              </span>
            )}
            <span
              className={cn(
                narrowOnly,
                "ml-auto shrink-0 text-xs text-muted-foreground num",
              )}
            >
              {item.time}
            </span>
          </span>
          <span className="block min-w-0 truncate text-xs text-muted-foreground">
            {item.reason}
          </span>
          {agentColumn && (
            <span
              className={cn(
                narrowOnly,
                "mt-[3px] block truncate font-mono text-xs text-muted-foreground",
              )}
            >
              {item.agent}
            </span>
          )}
        </span>
        <span className={wideOnly} />
        <span className={numberCell} />
        <span className={numberCell} />
        <span className={numberCell}>{item.time}</span>
      </div>
    </li>
  )
}

const sectionHead =
  "flex items-baseline justify-between px-1 pb-1 text-xs leading-5 font-medium text-muted-foreground"
const sectionCard = "divide-y overflow-hidden rounded-xl border bg-card"

/**
 * The counts, then the feed. The feed is as tall as its sections. In a parent
 * with a fixed height it scrolls when the sections are taller.
 */
export function RunsFeed({
  pinned,
  items,
  counts,
  filter,
  onFilter,
  pending = false,
  summary,
  controls,
  agentColumn,
  empty = "No thread yet.",
  footer,
  className,
}: RunsFeedProps) {
  // The day heads and the times since move on each minute.
  const minute = useMinute()
  const today = localDay(new Date(minute))
  const sections = React.useMemo(
    () => feedSections(pinned, items, filter, today),
    [pinned, items, filter, today],
  )
  const steps = new Map(useLive().map((run) => [run.id, run.step]))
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
        className="mt-2 min-h-0 overflow-y-auto"
      >
        {sections.length === 0 ? (
          <p
            data-slot="runs-feed-empty"
            className="rounded-xl border px-3.5 py-5 text-ui leading-5 text-muted-foreground"
          >
            {none ? empty : pending ? " " : "No thread matches this filter."}
          </p>
        ) : (
          <div
            className={cn(
              "flex flex-col gap-3 transition-opacity",
              pending && "opacity-60",
            )}
          >
            {sections.map((section) => (
              <section
                key={section.key}
                data-section={section.key}
                aria-label={section.head}
              >
                <h3 className={sectionHead}>
                  <span>{section.head}</span>
                  <span className="num">{section.items.length}</span>
                </h3>
                <ul className={sectionCard}>
                  {section.items.map((item) =>
                    item.kind === "thread" ? (
                      <ThreadRow
                        key={item.key}
                        item={item}
                        agentColumn={agentColumn}
                        nowMs={minute}
                        step={steps.get(item.run.id) ?? null}
                      />
                    ) : (
                      <MissedRow
                        key={item.key}
                        item={item}
                        agentColumn={agentColumn}
                      />
                    ),
                  )}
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

/**
 * The thread feed of a query with its filter, its summary and its "Load
 * older threads" button. The agent page and the Runs screen both use it.
 * `useFeed` is a hook: it gives the pages of the filter that the panel
 * shows. The feed of a new filter loads behind the old one, so a click on a
 * count never swaps the feed for a skeleton.
 */
export function FeedPanel({
  useFeed,
  pending = false,
  ...props
}: {
  useFeed: (
    filter: ApiThreadFilter,
  ) => UseSuspenseInfiniteQueryResult<InfiniteData<ThreadFeedResponse>>
  /** True while the parent holds a change that the feed has not caught up. */
  pending?: boolean
} & Pick<RunsFeedProps, "agentColumn" | "empty" | "controls" | "className">) {
  const [filter, setFilter] = React.useState<ApiThreadFilter>("all")
  const shown = React.useDeferredValue(filter)
  // oxlint-disable-next-line react/hooks -- each parent gives one hook that calls the same hooks on each render
  const feed = useFeed(shown)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed
  const { pages } = feed.data
  // Each page has the counts and the totals of all threads. The first page
  // is the newest, and only it has the pinned threads.
  const first = pages[0]
  // The start labels of the runs move on with the day.
  const minute = useMinute()
  const pinned = React.useMemo(
    () => (first?.pinned ?? []).map((thread) => toThreadItem(thread, minute)),
    [first, minute],
  )
  const items = React.useMemo(
    () =>
      toFeedItems(
        pages.flatMap((page) => page.feed),
        minute,
        new Set(pinned.map((item) => item.key)),
      ),
    [pages, pinned, minute],
  )

  if (first === undefined) {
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
      pinned={pinned}
      items={items}
      counts={first.counts}
      filter={filter}
      onFilter={setFilter}
      pending={pending || filter !== shown}
      summary={feedSummary(first)}
      footer={
        // The missed slots all come with the first page.
        hasNextPage && shown !== "missed" ? (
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
            Load older threads
          </Button>
        ) : undefined
      }
    />
  )
}

const SKELETON_ROWS = ["w-3/5", "w-2/5", "w-1/2", "w-2/5", "w-3/5", "w-1/3"]

/**
 * The feed while its first page loads. It uses the grid and the paddings of
 * the real feed, so the rows do not move when the threads come.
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
          {["w-14", "w-24", "w-22"].map((width) => (
            <Skeleton key={width} className={cn("h-7 rounded-full", width)} />
          ))}
        </div>
        {controls && <div className={countsGroup}>{controls}</div>}
        <span
          className={cn(summaryLine, "flex items-center @2xl/feed:justify-end")}
        >
          <Skeleton className="h-3 w-44" />
        </span>
      </div>
      <div
        data-slot="runs-feed-skeleton-card"
        className="mt-2 min-h-0 overflow-hidden"
      >
        <div className={sectionHead}>
          <span className="flex h-5 items-center">
            <Skeleton className="h-3 w-28" />
          </span>
          <span className="flex h-5 items-center">
            <Skeleton className="h-3 w-3" />
          </span>
        </div>
        <ul className={sectionCard}>
          {SKELETON_ROWS.map((title, row) => (
            <li key={row} className={rowGrid}>
              <span className={dotCell}>
                <Skeleton className="size-2 rounded-full" />
              </span>
              <span className="block min-w-0">
                <span className="flex h-5 items-center gap-2">
                  <Skeleton className={cn("h-3.5", title)} />
                  {agentColumn && (
                    <Skeleton className={cn(wideOnly, "h-3 w-20")} />
                  )}
                  <Skeleton className={cn(narrowOnly, "ml-auto h-3 w-6")} />
                </span>
                <span className="flex h-5 items-center">
                  <Skeleton className="h-3 w-4/5" />
                </span>
                <span
                  className={cn(narrowOnly, "mt-[3px] flex h-4 items-center")}
                >
                  <Skeleton className="h-3 w-2/5" />
                </span>
              </span>
              <span className={wideOnly} />
              {["w-10", "w-9", "w-12"].map((width) => (
                <span key={width} className={cn(numberCell, "h-5")}>
                  <Skeleton className={cn("mt-1 ml-auto h-3", width)} />
                </span>
              ))}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
