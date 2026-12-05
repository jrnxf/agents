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
  ChevronUpIcon,
  ExternalLinkIcon,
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
import { levelLabel, ResultIcon, StatusIcon } from "@/components/run/status"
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
// The counts themselves. A narrow feed scrolls them sideways in one line.
const chipsGroup =
  "no-scrollbar flex min-w-0 basis-full scroll-fade-x items-center gap-1.5 overflow-x-auto @lg/feed:basis-auto @lg/feed:flex-wrap @lg/feed:overflow-visible"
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
   The feed: the entries by day. A failed run and a waiting run are open.
   A wide feed has a time column. A narrow feed (a phone) puts the time in
   the line under the title, and each row is one tap target of 44px.
------------------------------------------------------------------ */

// Time, icon, (agent,) text, numbers. A narrow feed: icon, text, cost.
const rowBase =
  "relative grid min-h-11 grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-2.5 px-4 py-2.5 hover:bg-muted/60 @lg/feed:min-h-0 @lg/feed:gap-x-3 @lg/feed:rounded-lg @lg/feed:px-2 @lg/feed:py-[0.5625rem]"
const rowCols = "@lg/feed:grid-cols-[3.25rem_1.375rem_minmax(0,1fr)_auto]"
const rowColsAgent =
  "@lg/feed:grid-cols-[3.25rem_1.375rem_6.5rem_minmax(0,1fr)_auto]"
const rowClass = (agentColumn: boolean | undefined) =>
  cn(rowBase, agentColumn ? rowColsAgent : rowCols)
// An entry and the box under it. A narrow feed rules a line under each.
const entryWrap = "border-b last:border-b-0 @lg/feed:border-b-0"
const timeCell =
  "hidden pt-px text-right text-[0.8125rem] leading-5 text-muted-foreground num @lg/feed:block"
const titleLine =
  "line-clamp-2 text-sm leading-[1.3] font-medium @lg/feed:block @lg/feed:truncate @lg/feed:leading-5"
const metaLine =
  "mt-[3px] block truncate text-[0.78125rem] leading-4 text-muted-foreground num @lg/feed:mt-0 @lg/feed:text-[0.8125rem] @lg/feed:leading-5"
// The duration and the cost, in two columns so the numbers line up.
const numberCols =
  "grid grid-cols-[4.5rem_3.25rem] text-right text-[0.8125rem] leading-5 text-muted-foreground num"
const phoneRight =
  "text-[0.78125rem] leading-[1.3] whitespace-nowrap text-muted-foreground num @lg/feed:hidden"
// The link to the run covers its row. The controls in the row sit above it.
const cover =
  "absolute inset-0 rounded-[inherit] outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
const above = "relative z-10"
// A narrow feed runs its rows to the edges of the card.
const feedList = "pb-1 @lg/feed:p-3"

/** The ring of a run in a narrow feed. */
function Ring({ run }: { run: Run }) {
  const found = run.status === "succeeded" ? run.level : null
  return (
    <span
      aria-hidden
      data-ring={found ?? run.status}
      className={cn(
        "mt-[3px] size-3 rounded-full border-2 @lg/feed:hidden",
        found === "warn" || run.status === "waiting"
          ? "border-attn-dot bg-attn-dot/25"
          : found === "alert" || run.status === "failed"
            ? "border-destructive bg-destructive/25"
            : run.status === "succeeded"
              ? "border-pass"
              : run.status === "running"
                ? "border-live-dot bg-live-dot/25"
                : run.status === "scheduled"
                  ? "border-dashed border-muted-foreground/50"
                  : "border-muted-foreground/60"
      )}
    />
  )
}

/** The icon of a run: the ring in a narrow feed, the result icon in a wide one. */
function RunIcon({ run }: { run: Run }) {
  return (
    <>
      <Ring run={run} />
      <ResultIcon
        status={run.status}
        level={run.level}
        className="mt-0.5 hidden @lg/feed:flex"
      />
    </>
  )
}

/** One dot for each run of a stack, in the color of its result. */
function Dot({ run }: { run: Run }) {
  const found = run.status === "succeeded" ? run.level : null
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        found === "warn"
          ? "bg-attn-dot"
          : found === "alert" || run.status === "failed"
            ? "bg-destructive"
            : run.status === "succeeded"
              ? "bg-pass"
              : "bg-muted-foreground/60"
      )}
    />
  )
}

/** The words of a result, for a screen reader: "Passed, worth a look". */
function resultWords(run: Run): string {
  const found = run.status === "succeeded" ? run.level : null
  return found === "warn" || found === "alert"
    ? `${stateWord[run.status]}, ${levelLabel[found].toLowerCase()}`
    : stateWord[run.status]
}

/** "15s", "1m 06s": the short duration of a narrow feed. */
function ShortDuration({ run }: { run: Run }) {
  if (run.liveSince !== null) return <LiveDuration since={run.liveSince} />
  return run.secs < 60 ? `${run.secs}s` : run.dur
}

/** The agent of an entry, as a column of a wide feed. */
function AgentCell({ agent }: { agent: string }) {
  return (
    <span className="hidden truncate font-mono text-[0.8125rem] leading-5 font-medium @lg/feed:block">
      {agent}
    </span>
  )
}

/** The agent in the line under the title, in a narrow feed. */
function AgentInline({ agent }: { agent: string }) {
  return (
    <span className="@lg/feed:hidden">
      <span className="font-mono">{agent}</span>
      <Sep />
    </span>
  )
}

/** Words that only a narrow feed shows in the line under the title. */
function Narrow({ children }: { children: React.ReactNode }) {
  return (
    <span className="@lg/feed:hidden">
      <Sep />
      {children}
    </span>
  )
}

/** Words that only a wide feed shows in the line under the title. */
function Wide({ children }: { children: React.ReactNode }) {
  return (
    <span className="hidden @lg/feed:inline">
      <Sep />
      {children}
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

/** The link of a result as a small chip, so the entry stays one line high. */
function ResultChip({ link }: { link: ResultLink }) {
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noreferrer"
      data-result-link
      className={cn(
        above,
        "-my-0.5 hidden h-6 shrink-0 items-center gap-2 rounded-full border bg-background px-2.5 text-xs font-medium whitespace-nowrap hover:bg-muted @lg/feed:inline-flex",
        focusRing
      )}
    >
      {link.chip}
      <ExternalLinkIcon aria-hidden className="size-3 text-muted-foreground" />
      <span className="sr-only">, opens in a new tab</span>
    </a>
  )
}

/** The row of one run: the result first, then the number and the title. */
function RunRow({
  run,
  agentColumn,
  note,
}: {
  run: Run
  agentColumn?: boolean
  /** Replaces the title, for example the reason of a queued run. */
  note?: string
}) {
  // A queued run has no duration and no cost yet.
  const started = run.status !== "scheduled"
  // A run with no result sentence shows its title as the result.
  const last = note ?? (run.title === run.summary ? "" : run.title)
  // The kind of a failure that a retry from the step cannot fix, so the row
  // says why it offers only a new start.
  const failure =
    run.fail?.kind == null ? null : failureView({ ...run.fail, detail: null })
  const kindLabel = failure !== null && !failure.fromStep ? failure.label : null
  return (
    <div className={rowClass(agentColumn)}>
      <span className={timeCell}>{run.time}</span>
      <RunIcon run={run} />
      {agentColumn && <AgentCell agent={run.agent} />}
      <span className="min-w-0">
        <Link
          to="/runs/$runId"
          params={{ runId: run.id }}
          data-run={run.id}
          className={cover}
        >
          <span className="sr-only">
            {resultWords(run)}, run #{run.n}:
          </span>
        </Link>
        <span className="flex min-w-0 items-start gap-2">
          <span
            className={cn(
              titleLine,
              "min-w-0",
              run.status === "failed" && "text-destructive",
              run.status === "scheduled" && "text-muted-foreground"
            )}
          >
            <CodeSpans text={run.summary} />
          </span>
          {run.link && <ResultChip link={run.link} />}
        </span>
        <span className={metaLine}>
          {run.status !== "succeeded" && (
            <>
              <span className={stateTone[run.status]}>
                {stateWord[run.status]}
              </span>
              <Sep />
            </>
          )}
          {kindLabel && (
            <>
              {kindLabel}
              <Sep />
            </>
          )}
          {agentColumn && <AgentInline agent={run.agent} />}
          <span className="font-mono">#{run.n}</span>
          <Narrow>{run.time}</Narrow>
          {started && (
            <Narrow>
              <ShortDuration run={run} />
            </Narrow>
          )}
          {agentColumn && <Wide>{startedBy[run.trigger]}</Wide>}
          {/* A narrow feed has room only for the reason of a queued run. */}
          {note && <Narrow>{note}</Narrow>}
          {last && <Wide>{last}</Wide>}
        </span>
      </span>
      <span className={phoneRight}>{started ? run.cost : ""}</span>
      <span className={cn(numberCols, "hidden @lg/feed:grid")}>
        <span>{started ? <Duration run={run} /> : ""}</span>
        <span>{started ? run.cost : ""}</span>
      </span>
    </div>
  )
}

// The box under an open entry starts under the text of the row.
const openBox =
  "mx-4 mb-2.5 ml-[2.625rem] flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-3 py-2.5 text-[0.8125rem] leading-5 @lg/feed:mt-0 @lg/feed:mr-2 @lg/feed:mb-2 @lg/feed:ml-[6.625rem]"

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

/** At most this many dots show for a stack, in a wide and a narrow feed. */
const MAX_DOTS = 8
const MAX_DOTS_NARROW = 4

/**
 * A stack of runs with the same result. The newest run leads it: a wide feed
 * shows that run, with a chip that opens the earlier runs under it. A narrow
 * feed shows the stack as one row, and a tap opens all its runs.
 */
function FoldRow({
  item,
  agentColumn,
}: {
  item: Extract<FeedItem, { kind: "fold" }>
  agentColumn?: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const kidsId = React.useId()
  const newest = item.runs[0]
  const older = item.runs.slice(1)
  const oldest = older[older.length - 1]
  if (!newest || !oldest) return null
  const count = item.runs.length
  const last = newest.title === newest.summary ? "" : newest.title
  const dots = (max: number) => (
    <span className="inline-flex items-center gap-[3px] align-[-1px]">
      {item.runs.slice(0, max).map((run) => (
        <Dot key={run.id} run={run} />
      ))}
    </span>
  )
  const toggle = () => setOpen(!open)
  return (
    <div
      data-feed-fold={item.key}
      data-open={open || undefined}
      className={entryWrap}
    >
      <div
        className={cn(
          rowClass(agentColumn),
          open && "bg-muted/40 @lg/feed:bg-transparent"
        )}
      >
        <span className={timeCell}>{newest.time}</span>
        <RunIcon run={newest} />
        {agentColumn && <AgentCell agent={item.agent} />}
        <span className="min-w-0">
          <Link
            to="/runs/$runId"
            params={{ runId: newest.id }}
            data-run={newest.id}
            className={cn(cover, "hidden @lg/feed:block")}
          >
            <span className="sr-only">
              {resultWords(newest)}, run #{newest.n}:
            </span>
          </Link>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={kidsId}
            onClick={toggle}
            className={cn(cover, "@lg/feed:hidden")}
          >
            <span className="sr-only">
              {count} runs, {item.label}:
            </span>
          </button>
          <span className="flex min-w-0 items-start gap-2">
            <span className={cn(titleLine, "min-w-0")}>
              <CodeSpans text={newest.summary} />
            </span>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={kidsId}
              onClick={toggle}
              className={cn(
                above,
                "hidden h-5 shrink-0 items-center gap-1 rounded-full border px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground @lg/feed:inline-flex",
                focusRing
              )}
            >
              {dots(MAX_DOTS)}
              <span className="ml-0.5 num">×{count}</span>
              <span className="sr-only">runs, {item.label}</span>
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-3 transition-transform",
                  open && "rotate-180"
                )}
              />
            </button>
          </span>
          <span className={metaLine}>
            <span className="hidden @lg/feed:inline">
              {agentColumn && <AgentInline agent={item.agent} />}
              <span className="font-mono">#{newest.n}</span>
              {last && (
                <>
                  <Sep />
                  {last}
                </>
              )}
              <Sep />
              also <span className="font-mono">#{oldest.n}</span>
              {older.length === 1 ? (
                <> at {item.since}</>
              ) : (
                <>
                  {" "}
                  to <span className="font-mono">
                    #{older[0]?.n}
                  </span> since {item.since}
                </>
              )}
            </span>
            <span className="@lg/feed:hidden">
              {agentColumn && <AgentInline agent={item.agent} />}
              {open ? (
                <>
                  {count} runs
                  <Sep />
                  {item.label}
                </>
              ) : (
                <>
                  {dots(MAX_DOTS_NARROW)}
                  <span className="ml-1.5 num">×{count}</span>
                </>
              )}
              <Sep />
              {item.span}
            </span>
          </span>
        </span>
        <span className={phoneRight}>
          {open ? <ChevronUpIcon aria-hidden className="size-4" /> : item.cost}
        </span>
        <span className="hidden @lg/feed:block">
          <span className={numberCols}>
            <span className="text-foreground">
              <Duration run={newest} />
            </span>
            <span className="text-foreground">{newest.cost}</span>
          </span>
          <span className={numberCols}>
            <span>{count} runs</span>
            <span>{item.cost}</span>
          </span>
        </span>
      </div>
      {open && (
        <div
          id={kidsId}
          className="border-t @lg/feed:mb-1 @lg/feed:ml-[5.875rem] @lg/feed:border-t-0 @lg/feed:border-l @lg/feed:pl-3"
        >
          {item.runs.map((run, index) => (
            <KidRow key={run.id} run={run} newest={index === 0} />
          ))}
        </div>
      )}
    </div>
  )
}

/** A run of an open stack: only what differs from the stack. */
function KidRow({ run, newest }: { run: Run; newest: boolean }) {
  return (
    <Link
      to="/runs/$runId"
      params={{ runId: run.id }}
      data-run={run.id}
      className={cn(
        "flex h-11 items-center gap-1.5 border-b bg-muted/25 pr-4 pl-[2.625rem] text-[0.8125rem] last:border-b-0 hover:bg-muted/60 @lg/feed:grid @lg/feed:h-auto @lg/feed:grid-cols-[1.375rem_minmax(0,1fr)_auto] @lg/feed:gap-x-3 @lg/feed:rounded-md @lg/feed:border-b-0 @lg/feed:bg-transparent @lg/feed:py-[0.3125rem] @lg/feed:pr-2 @lg/feed:pl-0 @lg/feed:leading-5",
        newest && "@lg/feed:hidden",
        focusRing,
        "focus-visible:ring-inset"
      )}
    >
      <Dot run={run} />
      <span className="min-w-0 truncate">
        <span className="sr-only">{resultWords(run)}, run </span>
        <span className="font-mono">#{run.n}</span>
        <Sep />
        <span className="text-muted-foreground @lg/feed:text-muted-foreground">
          {run.time}
        </span>
      </span>
      <span className="ml-auto text-[0.78125rem] whitespace-nowrap text-muted-foreground num @lg/feed:hidden">
        <ShortDuration run={run} />
        <Sep />
        {run.cost}
      </span>
      <span className={cn(numberCols, "hidden @lg/feed:grid")}>
        <span>
          <Duration run={run} />
        </span>
        <span>{run.cost}</span>
      </span>
    </Link>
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
        <div
          data-feed-entry={item.run.id}
          data-state={item.run.status}
          className={entryWrap}
        >
          <RunRow run={item.run} agentColumn={agentColumn} />
          {item.run.status === "failed" && <FailedBox run={item.run} />}
          {item.run.status === "waiting" && <WaitingBox run={item.run} />}
        </div>
      )
    case "queued":
      return (
        <div data-feed-queued={item.run.id} className={entryWrap}>
          <RunRow run={item.run} agentColumn={agentColumn} note={item.reason} />
        </div>
      )
    case "fold":
      return <FoldRow item={item} agentColumn={agentColumn} />
    case "missed": {
      const Icon = item.cause === "skipped" ? SkipForwardIcon : PowerOffIcon
      return (
        <div
          data-feed-missed={item.key}
          data-cause={item.cause}
          className={entryWrap}
        >
          <div className={cn(rowClass(agentColumn), "hover:bg-transparent")}>
            <span className={timeCell}>{item.time}</span>
            <Icon
              aria-hidden
              className="mt-px size-4 text-muted-foreground @lg/feed:mt-0.5"
            />
            {agentColumn && <AgentCell agent={item.agent} />}
            <span className="min-w-0">
              <span className={titleLine}>{item.title}</span>
              <span className={cn(metaLine, "whitespace-normal")}>
                {agentColumn && <AgentInline agent={item.agent} />}
                <span className="@lg/feed:hidden">
                  {item.time}
                  <Sep />
                </span>
                {item.reason}
              </span>
            </span>
          </div>
        </div>
      )
    }
  }
}

function DayHead({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-4 pt-2.5 pb-1 text-xs leading-5 tracking-[0.04em] text-muted-foreground uppercase @lg/feed:pt-3 @lg/feed:pb-0.5 @lg/feed:pl-[4.5rem] @lg/feed:text-[0.8125rem] @lg/feed:tracking-normal @lg/feed:normal-case @lg/feed:first:pt-0">
      {children}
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
              feedList,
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
        className
      )}
    >
      <div className={cn(countsRowOf(controls), "shrink-0")}>
        <div className={chipsGroup}>
          {["w-16", "w-22", "w-20"].map((width) => (
            <Skeleton
              key={width}
              className={cn("h-7 shrink-0 rounded-full", width)}
            />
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
        <div className={feedList}>
          <DayHead>
            <span className="flex h-5 items-center">
              <Skeleton className="h-3 w-28" />
            </span>
          </DayHead>
          {SKELETON_ROWS.map(([title, line, agent], row) => (
            <div key={row} className={entryWrap}>
              <div
                className={cn(rowClass(agentColumn), "hover:bg-transparent")}
              >
                <span className="hidden h-5 items-center justify-end @lg/feed:flex">
                  <Skeleton className="h-3 w-9" />
                </span>
                <Skeleton className="mt-[3px] size-3 rounded-full @lg/feed:hidden" />
                <Skeleton className="mt-0.5 hidden size-4 rounded-full @lg/feed:block" />
                {agentColumn && (
                  <span className="hidden h-5 items-center @lg/feed:flex">
                    <Skeleton className={cn("h-3.5", agent)} />
                  </span>
                )}
                <span className="grid min-w-0">
                  <span className="flex h-[1.1375rem] items-center @lg/feed:h-5">
                    <Skeleton className={cn("h-3.5", title)} />
                  </span>
                  <span className="mt-[3px] flex h-4 items-center @lg/feed:mt-0 @lg/feed:h-5">
                    <Skeleton className={cn("h-3", line)} />
                  </span>
                </span>
                <span className="flex h-[1.1375rem] items-center @lg/feed:hidden">
                  <Skeleton className="h-3 w-10" />
                </span>
                <span
                  className={cn(
                    numberCols,
                    "hidden h-5 items-center @lg/feed:grid"
                  )}
                >
                  <Skeleton className="ml-auto h-3.5 w-11" />
                  <Skeleton className="ml-auto h-3.5 w-9" />
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
