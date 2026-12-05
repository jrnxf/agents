// The run feed (spec 7): the counts that filter it, then the entries by day.
// The service builds the entries. This file only draws them, so the agent
// page and a screen of all agents can share it.
import * as React from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import type {
  InfiniteData,
  UseSuspenseInfiniteQueryResult,
} from "@tanstack/react-query"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  LayersIcon,
  PowerOffIcon,
  RotateCcwIcon,
  SkipForwardIcon,
} from "lucide-react"
import type {
  ApiFeedCounts,
  ApiFeedEntry,
  ApiFeedFilter,
  ApiRun,
} from "@platform/http/api-types"

import { cn } from "@/lib/utils"
import {
  feedChips,
  feedHead,
  feedSummary,
  toFeedItems,
  type FeedItem,
} from "@/api/feed-view"
import { failureView } from "@/api/failure"
import { CodeSpans } from "@/components/run/code-spans"
import { useRetryRun } from "@/api/queries"
import {
  liveDur,
  localDay,
  startedBy,
  type ResultLink,
  type Run,
  type RunStatus,
} from "@/api/view"
import { StatusIcon } from "@/components/run/status"
import { Button, buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"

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
const countsGroupOf = (controls: React.ReactNode) =>
  controls ? countsGroup : "contents"
// The summary stands at the right of the counts. With controls the row is
// too full for it in a feed under 74rem, so it has its own line there. The
// line does not depend on the counts, so the skeleton can hold its place.
const summaryLook =
  "text-xs leading-5 whitespace-nowrap text-muted-foreground num"
const summaryBeside = "ml-auto"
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
      <div className={countsGroupOf(controls)}>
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
                "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap text-muted-foreground hover:bg-muted/60 hover:text-foreground aria-pressed:border-foreground/40 aria-pressed:bg-selected aria-pressed:text-foreground",
                focusRing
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
   The feed: a timeline by day. A failed run and a waiting run are open.
------------------------------------------------------------------ */

// Time, node of the timeline, entry.
const rowGrid = "grid grid-cols-[3rem_1.25rem_minmax(0,1fr)] gap-x-2.5"
const timeCell =
  "pt-[0.4375rem] text-right text-xs leading-5 text-muted-foreground num"
// The line of the timeline, through the middle of the nodes.
const timeline =
  "relative px-3 py-3 before:absolute before:inset-y-3 before:left-[calc(0.75rem+3rem+0.625rem+0.625rem-0.5px)] before:w-px before:bg-border"

// The entry: its text, then the duration and the cost. A narrow feed has no
// room for the two numbers, so they move into the second line of the text.
const entryBase =
  "grid w-full grid-cols-[minmax(0,1fr)] items-start gap-x-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted/60"
const entryCols = "@lg/feed:grid-cols-[minmax(0,1fr)_4.5rem_3.25rem]"
const entryColsAgent =
  "@lg/feed:grid-cols-[6.5rem_minmax(0,1fr)_4.5rem_3.25rem]"
const numberCell =
  "hidden pt-px text-right text-[0.8125rem] leading-5 text-muted-foreground num @lg/feed:block"

function entryClass(agentColumn: boolean | undefined) {
  return cn(entryBase, agentColumn ? entryColsAgent : entryCols, focusRing)
}

function Node({ children }: { children: React.ReactNode }) {
  return (
    <span className="relative z-10 flex size-5 items-center justify-center rounded-full bg-background">
      {children}
    </span>
  )
}

/** The agent of an entry, as a column. A narrow feed shows it in the text. */
function AgentCell({ agent }: { agent: string }) {
  return (
    <span className="hidden truncate font-mono text-[0.8125rem] leading-5 font-medium @lg/feed:block">
      {agent}
    </span>
  )
}

function AgentInline({ agent }: { agent: string }) {
  return (
    <span className="@lg/feed:hidden">
      <span className="font-mono">{agent}</span>
      <Sep />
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

/** The duration and the cost, in the text of a narrow feed. */
function NumbersInline({ dur, cost }: { dur: React.ReactNode; cost: string }) {
  return (
    <span className="@lg/feed:hidden">
      {dur && (
        <>
          <Sep />
          {dur}
        </>
      )}
      <Sep />
      {cost}
    </span>
  )
}

/** The words of one run: the result first, then state, number and title. */
function RunText({
  run,
  agentColumn,
  note,
}: {
  run: Run
  agentColumn?: boolean
  /** Replaces the title, for example the reason of a queued run. */
  note?: string
}) {
  // A run with no result sentence shows its title as the result.
  const last = note ?? (run.title === run.summary ? "" : run.title)
  // The kind of a failure that a retry from the step cannot fix, so the row
  // says why it offers only a new start.
  const failure =
    run.fail?.kind == null ? null : failureView({ ...run.fail, detail: null })
  const kindLabel = failure !== null && !failure.fromStep ? failure.label : null
  return (
    <span className="min-w-0">
      <span
        className={cn(
          "block truncate text-[0.8125rem] leading-5 font-medium",
          run.status === "failed" && "text-destructive"
        )}
      >
        <CodeSpans text={run.summary} />
      </span>
      <span className="block truncate text-xs leading-5 text-muted-foreground num">
        <span className={stateTone[run.status]}>{stateWord[run.status]}</span>
        <Sep />
        {kindLabel && (
          <>
            {kindLabel}
            <Sep />
          </>
        )}
        {agentColumn && <AgentInline agent={run.agent} />}
        <span className="font-mono">#{run.n}</span>
        {/* A queued run has no duration and no cost yet. */}
        {run.status !== "scheduled" && (
          <NumbersInline dur={<Duration run={run} />} cost={run.cost} />
        )}
        {agentColumn && (
          <>
            <Sep />
            {startedBy[run.trigger]}
          </>
        )}
        {last && (
          <>
            <Sep />
            {last}
          </>
        )}
      </span>
    </span>
  )
}

// An entry with a result link has two links, and a link cannot hold a link.
// So the entry is a box, the link to the run covers it, and the chip of the
// result sits above that cover.
const entryColsLink =
  "grid-cols-[minmax(0,1fr)_auto] @lg/feed:grid-cols-[minmax(0,1fr)_auto_4.5rem_3.25rem]"
const entryColsLinkAgent =
  "grid-cols-[minmax(0,1fr)_auto] @lg/feed:grid-cols-[6.5rem_minmax(0,1fr)_auto_4.5rem_3.25rem]"
const coverLink =
  "block min-w-0 outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"

/** The link of a result as a small chip, so the entry stays one line high. */
function ResultChip({ link }: { link: ResultLink }) {
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noreferrer"
      data-result-link
      className={cn(
        "relative z-10 -mt-px inline-flex h-6 shrink-0 items-center gap-2 self-start rounded-full border bg-background px-2.5 text-xs font-medium whitespace-nowrap hover:bg-muted",
        focusRing
      )}
    >
      {link.chip}
      <ExternalLinkIcon aria-hidden className="size-3 text-muted-foreground" />
      <span className="sr-only">, opens in a new tab</span>
    </a>
  )
}

function RunLink({
  run,
  agentColumn,
  note,
  className,
}: {
  run: Run
  agentColumn?: boolean
  note?: string
  className?: string
}) {
  // A queued run has no duration and no cost yet.
  const started = run.status !== "scheduled"
  const numbers = (
    <>
      <span className={numberCell}>
        {started ? <Duration run={run} /> : ""}
      </span>
      <span className={numberCell}>{started ? run.cost : ""}</span>
    </>
  )
  if (run.link) {
    return (
      <div
        className={cn(
          entryBase,
          agentColumn ? entryColsLinkAgent : entryColsLink,
          "relative",
          className
        )}
      >
        {agentColumn && <AgentCell agent={run.agent} />}
        <Link
          to="/runs/$runId"
          params={{ runId: run.id }}
          data-run={run.id}
          className={coverLink}
        >
          <RunText run={run} agentColumn={agentColumn} note={note} />
        </Link>
        <ResultChip link={run.link} />
        {numbers}
      </div>
    )
  }
  return (
    <Link
      to="/runs/$runId"
      params={{ runId: run.id }}
      data-run={run.id}
      className={cn(entryClass(agentColumn), className)}
    >
      {agentColumn && <AgentCell agent={run.agent} />}
      <RunText run={run} agentColumn={agentColumn} note={note} />
      {numbers}
    </Link>
  )
}

const openBox =
  "mt-1 mb-1.5 ml-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-3 py-2.5 text-[0.8125rem] leading-5"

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
  // The first line of the entry shows the message when the run has no result
  // sentence, or when the message is the text of the model. The box then says
  // what a retry does.
  const repeats = message === "" || message === run.summary || !!view.said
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
    <div data-feed-open="failed" className={openBox}>
      <span className="min-w-0 flex-1 basis-56 text-muted-foreground">
        {text}
      </span>
      <Button
        size="sm"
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
            }
          )
        }
      >
        <RotateCcwIcon />
        {from === "start" ? "Retry from the start" : `Retry from step ${step}`}
      </Button>
      {retry.isError && (
        <p
          role="alert"
          className="basis-full text-xs leading-5 text-destructive"
        >
          {retry.error.message}
        </p>
      )}
    </div>
  )
}

function WaitingBox({ run }: { run: Run }) {
  return (
    <div data-feed-open="waiting" className={openBox}>
      <span className="min-w-0 flex-1 basis-56 text-muted-foreground">
        The run waits for your answer. It uses no tokens while it waits.
      </span>
      <Link
        to="/runs/$runId"
        params={{ runId: run.id }}
        className={buttonVariants({ size: "sm" })}
      >
        Review
      </Link>
    </div>
  )
}

function Row({
  time,
  node,
  children,
  ...props
}: {
  time: string
  node: React.ReactNode
  children: React.ReactNode
} & React.ComponentProps<"div">) {
  return (
    <div className={rowGrid} {...props}>
      <span className={timeCell}>{time}</span>
      <span className="pt-[0.4375rem]">
        <Node>{node}</Node>
      </span>
      <div className="min-w-0 pb-1">{children}</div>
    </div>
  )
}

function FoldRow({
  item,
  agentColumn,
}: {
  item: Extract<FeedItem, { kind: "fold" }>
  agentColumn?: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const newest = item.runs[0]
  const oldest = item.runs[item.runs.length - 1]
  if (!newest || !oldest) return null
  const sameDay = item.firstDay === item.day
  return (
    <Row
      data-feed-fold={item.key}
      time={sameDay ? item.time : ""}
      node={<LayersIcon aria-hidden className="size-4 text-pass" />}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={entryClass(agentColumn)}
      >
        {agentColumn && <AgentCell agent={item.agent} />}
        <span className="min-w-0">
          <span className="flex items-center gap-1 text-[0.8125rem] leading-5 font-medium">
            <span className="truncate">
              {item.runs.length} runs, {item.label}
            </span>
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform",
                open && "rotate-90"
              )}
            />
          </span>
          <span className="block truncate text-xs leading-5 text-muted-foreground num">
            All passed
            <Sep />
            {agentColumn && <AgentInline agent={item.agent} />}
            <span className="font-mono">#{oldest.n}</span> to{" "}
            <span className="font-mono">#{newest.n}</span>
            <NumbersInline dur={item.dur} cost={item.cost} />
            {item.span && (
              <>
                <Sep />
                {item.span}
              </>
            )}
          </span>
        </span>
        <span className={numberCell}>{item.dur}</span>
        <span className={numberCell}>{item.cost}</span>
      </button>
      {open && (
        <div className="mt-1 mb-1.5 ml-2.5 divide-y overflow-hidden rounded-lg border">
          {item.runs.map((run) => (
            <RunLink
              key={run.id}
              run={run}
              className="rounded-none px-3 py-2 focus-visible:ring-inset"
            />
          ))}
        </div>
      )}
    </Row>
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
        <Row
          data-feed-entry={item.run.id}
          data-state={item.run.status}
          time={item.time}
          node={<StatusIcon status={item.run.status} />}
        >
          <RunLink run={item.run} agentColumn={agentColumn} />
          {item.run.status === "failed" && <FailedBox run={item.run} />}
          {item.run.status === "waiting" && <WaitingBox run={item.run} />}
        </Row>
      )
    case "queued":
      return (
        <Row
          data-feed-queued={item.run.id}
          time={item.time}
          node={<StatusIcon status="scheduled" />}
        >
          <RunLink
            run={item.run}
            agentColumn={agentColumn}
            note={item.reason}
          />
        </Row>
      )
    case "fold":
      return <FoldRow item={item} agentColumn={agentColumn} />
    case "missed":
      return (
        <Row
          data-feed-missed={item.key}
          data-cause={item.cause}
          time={item.time}
          node={
            item.cause === "skipped" ? (
              <SkipForwardIcon
                aria-hidden
                className="size-4 text-muted-foreground"
              />
            ) : (
              <PowerOffIcon
                aria-hidden
                className="size-4 text-muted-foreground"
              />
            )
          }
        >
          <div
            className={cn(
              entryBase,
              agentColumn ? entryColsAgent : entryCols,
              "mb-1 hover:bg-transparent"
            )}
          >
            {agentColumn && <AgentCell agent={item.agent} />}
            <span className="min-w-0 text-[0.8125rem] leading-5">
              <span className="block truncate font-medium">{item.title}</span>
              <span className="block text-xs text-muted-foreground">
                {agentColumn && <AgentInline agent={item.agent} />}
                {item.reason}
              </span>
            </span>
          </div>
        </Row>
      )
  }
}

function DayHead({ children }: { children: React.ReactNode }) {
  return (
    <div className={cn(rowGrid, "pt-3 pb-1 first:pt-0")}>
      <span />
      <span className="flex justify-center pt-1.5">
        <span className="relative z-10 size-1.5 rounded-full bg-foreground/40 ring-4 ring-background" />
      </span>
      <span className="px-2.5 text-xs leading-5 font-medium text-muted-foreground">
        {children}
      </span>
    </div>
  )
}

/**
 * The counts, then the feed. The card of the feed is as tall as its entries.
 * In a parent with a fixed height it scrolls when the entries are taller.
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
  const none = counts.all === 0 && counts.missed === 0
  return (
    <div
      data-slot="runs-feed"
      className={cn(
        "@container/feed flex max-h-full min-h-0 flex-col",
        className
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
        className="mt-3 min-h-0 overflow-y-auto rounded-xl border"
      >
        {items.length === 0 ? (
          <p
            data-slot="runs-feed-empty"
            className="px-3.5 py-5 text-[0.8125rem] leading-5 text-muted-foreground"
          >
            {none ? empty : pending ? " " : "No run matches this filter."}
          </p>
        ) : (
          <div
            className={cn(
              timeline,
              "transition-opacity",
              pending && "opacity-60"
            )}
          >
            {items.map((item, index) => {
              const head = feedHead(item, today)
              const before = items[index - 1]
              return (
                <React.Fragment key={item.key}>
                  {(!before || head !== feedHead(before, today)) && (
                    <DayHead>{head}</DayHead>
                  )}
                  <Entry item={item} agentColumn={agentColumn} />
                </React.Fragment>
              )
            })}
          </div>
        )}
        {footer && (
          <div className="flex justify-center px-3 pb-3">{footer}</div>
        )}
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
    filter: ApiFeedFilter
  ) => UseSuspenseInfiniteQueryResult<InfiniteData<Page>>
  /** True while the parent holds a change that the feed has not caught up. */
  pending?: boolean
} & Pick<RunsFeedProps, "agentColumn" | "empty" | "controls" | "className">) {
  const [filter, setFilter] = React.useState<ApiFeedFilter>("all")
  const shown = React.useDeferredValue(filter)
  const feed = useFeed(shown)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed
  const { pages } = feed.data
  const items = React.useMemo(
    () => toFeedItems(pages.flatMap((page) => page.feed)),
    [pages]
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
  ["w-3/5", "w-2/5", "w-24"],
  ["w-2/5", "w-1/3", "w-20"],
  ["w-1/2", "w-2/5", "w-24"],
  ["w-2/5", "w-1/4", "w-16"],
  ["w-3/5", "w-1/3", "w-20"],
  ["w-1/3", "w-1/4", "w-24"],
]

/**
 * The feed while its first page loads. It uses the grid, the paddings and the
 * timeline of the real feed, so the rows do not move when the runs come.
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
        className
      )}
    >
      <div className={cn(countsRowOf(controls), "shrink-0")}>
        <div className={countsGroupOf(controls)}>
          {["w-16", "w-22", "w-20"].map((width) => (
            <Skeleton key={width} className={cn("h-7 rounded-full", width)} />
          ))}
        </div>
        {controls && <div className={countsGroup}>{controls}</div>}
        <span
          className={cn(
            "flex h-5 items-center justify-end",
            controls ? summaryUnder : summaryBeside
          )}
        >
          <Skeleton className="h-3 w-44" />
        </span>
      </div>
      <div
        data-slot="runs-feed-skeleton-card"
        className="mt-3 min-h-0 overflow-hidden rounded-xl border"
      >
        <div className={timeline}>
          <DayHead>
            <span className="flex h-5 items-center">
              <Skeleton className="h-3 w-28" />
            </span>
          </DayHead>
          {SKELETON_ROWS.map(([title, line, agent], row) => (
            <div key={row} className={rowGrid}>
              <span className={cn(timeCell, "flex h-[1.6875rem] justify-end")}>
                <Skeleton className="mt-1 h-3 w-8" />
              </span>
              <span className="pt-[0.4375rem]">
                <Node>
                  <Skeleton className="size-3.5 rounded-full" />
                </Node>
              </span>
              <div className="min-w-0 pb-1">
                <div
                  className={cn(
                    entryBase,
                    agentColumn ? entryColsAgent : entryCols,
                    "hover:bg-transparent"
                  )}
                >
                  {agentColumn && (
                    <span className="hidden h-5 items-center @lg/feed:flex">
                      <Skeleton className={cn("h-3.5", agent)} />
                    </span>
                  )}
                  <span className="grid">
                    <span className="flex h-5 items-center">
                      <Skeleton className={cn("h-3.5", title)} />
                    </span>
                    <span className="flex h-5 items-center">
                      <Skeleton className={cn("h-3", line)} />
                    </span>
                  </span>
                  <span className={cn(numberCell, "h-5")}>
                    <Skeleton className="mt-1 ml-auto h-3.5 w-11" />
                  </span>
                  <span className={cn(numberCell, "h-5")}>
                    <Skeleton className="mt-1 ml-auto h-3.5 w-9" />
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
