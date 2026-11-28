import * as React from "react"
import {
  ChevronRightIcon,
  LayersIcon,
  PowerOffIcon,
  RotateCcwIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import {
  addDays,
  dayLabel,
  dayMonth,
  fmtDur,
  type Agent,
  type Run,
  type RunStatus,
} from "@/lib/data"
import { Button } from "@/components/ui/button"
import { StatusIcon } from "@/components/run/status"
import { Skeleton } from "@/components/ui/skeleton"

export type RunsAreaProps = {
  agent: Agent
  /** The runs of this agent, in any order. */
  runs: Run[]
  onOpen: (run: Run) => void
  onRetry?: (run: Run) => void
  /**
   * Slots where a schedule did not fire.
   * T21/T39: replace with the API. The service sends no missed slots yet.
   */
  missed?: Missed[]
  /** A control under the feed, such as "Load older runs". */
  footer?: React.ReactNode
  className?: string
}

export type Missed = { agent: string; day: string; time: string; why: string }

const pad2 = (n: number) => String(n).padStart(2, "0")
/** The calendar day of the browser, as YYYY-MM-DD. */
function localToday() {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}
type Filter = "all" | RunStatus | "missed"

/** One slot in time: a run, or a scheduled run that did not happen. */
type Slot = { key: string; day: string; time: string; run?: Run; miss?: Missed }

const stateWord: Record<RunStatus, string> = {
  running: "Running",
  waiting: "Waiting for approval",
  failed: "Failed",
  succeeded: "Passed",
  cancelled: "Cancelled",
  scheduled: "Scheduled",
}
const stateTone: Record<RunStatus, string> = {
  running: "text-live",
  waiting: "text-attn",
  failed: "text-destructive",
  succeeded: "",
  cancelled: "",
  scheduled: "",
}

const focusRing = "outline-none focus-visible:ring-3 focus-visible:ring-ring/50"

const durOf = (run: Run) => run.dur.replace(" active", "")
const Sep = () => <span className="mx-1.5 text-muted-foreground/50">·</span>

/** Newest first. */
function slotsOf(runs: Run[], missedDays: Missed[]): Slot[] {
  return [
    ...runs.map((r) => ({
      key: r.id,
      day: r.day,
      time: r.time,
      n: r.n,
      run: r,
    })),
    ...missedDays.map((m) => ({
      key: `missed-${m.day}`,
      day: m.day,
      time: m.time,
      n: 0,
      miss: m,
    })),
  ].sort(
    (a, b) =>
      `${b.day}${b.time}`.localeCompare(`${a.day}${a.time}`) || b.n - a.n
  )
}

/** One run, result first. Shows the result, state, number, start, duration and cost. */
function RunLine({
  run,
  onOpen,
  className,
}: {
  run: Run
  onOpen: (run: Run) => void
  className?: string
}) {
  return (
    <button
      type="button"
      data-run={run.id}
      onClick={() => onOpen(run)}
      className={cn(
        "grid w-full grid-cols-[1rem_minmax(0,1fr)_4.5rem_3.25rem] items-start gap-x-3 px-3.5 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:ring-inset",
        focusRing,
        className
      )}
    >
      <StatusIcon status={run.status} className="mt-0.5" />
      <span className="min-w-0">
        <span className="block truncate text-[0.8125rem] leading-5 font-medium">
          {run.summary}
        </span>
        <span className="block truncate text-xs leading-5 text-muted-foreground num">
          <span className={stateTone[run.status]}>{stateWord[run.status]}</span>
          <Sep />
          <span className="font-mono">#{run.n}</span>
          <Sep />
          {run.started}
          <Sep />
          {run.title}
        </span>
      </span>
      <span className="pt-px text-right text-[0.8125rem] leading-5 text-muted-foreground num">
        {durOf(run)}
      </span>
      <span className="pt-px text-right text-[0.8125rem] leading-5 text-muted-foreground num">
        {run.cost}
      </span>
    </button>
  )
}

/* ------------------------------------------------------------------
   The overview above the feed: the numbers only.
------------------------------------------------------------------ */

type OverviewProps = {
  runs: Run[]
  missedDays: Missed[]
  filter: Filter
  onFilter: (f: Filter) => void
}

/** The numbers, and each count filters the feed. */
function StatsOnly({ runs, missedDays, filter, onFilter }: OverviewProps) {
  const count = (s: RunStatus) => runs.filter((r) => r.status === s).length
  const done = runs.filter(
    (r) => r.status === "succeeded" || r.status === "failed"
  )
  const median = [...done].sort((a, b) => a.secs - b.secs)[
    Math.floor(done.length / 2)
  ]
  const total =
    done.length === 0
      ? ""
      : done[0]?.cost.endsWith("%")
        ? `${Math.round(done.reduce((s, r) => s + parseFloat(r.cost), 0) / done.length)}% of a window on average`
        : `$${done.reduce((s, r) => s + parseFloat(r.cost.slice(1)), 0).toFixed(2)} in total`
  const chips: { key: Filter; n: number; label: string; status?: RunStatus }[] =
    [
      { key: "all", n: runs.length, label: "runs" },
      {
        key: "succeeded",
        n: count("succeeded"),
        label: "passed",
        status: "succeeded",
      },
      { key: "failed", n: count("failed"), label: "failed", status: "failed" },
      {
        key: "waiting",
        n: count("waiting"),
        label: "waiting",
        status: "waiting",
      },
      { key: "running", n: count("running"), label: "live", status: "running" },
      {
        key: "cancelled",
        n: count("cancelled"),
        label: "cancelled",
        status: "cancelled",
      },
      { key: "missed", n: missedDays.length, label: "missed" },
    ]
  return (
    <div data-slot="runs-overview" className="flex h-7 items-center gap-1.5">
      {chips
        .filter((c) => c.key === "all" || c.n > 0)
        .map((c) => (
          <button
            key={c.key}
            type="button"
            data-filter={c.key}
            aria-pressed={filter === c.key}
            onClick={() => onFilter(filter === c.key ? "all" : c.key)}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground aria-pressed:border-foreground/40 aria-pressed:bg-selected aria-pressed:text-foreground",
              focusRing
            )}
          >
            {c.status && <StatusIcon status={c.status} className="size-3.5" />}
            {c.key === "missed" && <PowerOffIcon className="size-3.5" />}
            <span className="font-medium text-foreground num">{c.n}</span>
            {c.label}
          </button>
        ))}
      <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground num">
        {median && <>median {fmtDur(median.secs)}</>}
        {median && total && <Sep />}
        {total}
      </span>
    </div>
  )
}

/* ------------------------------------------------------------------
   The feed: a timeline by day. Failed runs are open. Repeats fold.
------------------------------------------------------------------ */

type Entry =
  | { type: "run"; key: string; day: string; run: Run }
  | { type: "fold"; key: string; day: string; runs: Run[] }
  | { type: "missed"; key: string; day: string; miss: Missed }

function buildFeed(slots: Slot[]): Entry[] {
  const out: Entry[] = []
  let i = 0
  while (i < slots.length) {
    const it = slots[i]
    if (!it) break
    if (it.miss) {
      out.push({ type: "missed", key: it.key, day: it.day, miss: it.miss })
      i++
      continue
    }
    const run = it.run!
    // The newest run always stands alone. Three or more repeats in a row fold.
    if (i > 0 && run.status === "succeeded" && run.fold) {
      let j = i
      while (
        j < slots.length &&
        slots[j]?.run?.status === "succeeded" &&
        slots[j]?.run?.fold === run.fold
      )
        j++
      if (j - i >= 3) {
        out.push({
          type: "fold",
          key: `fold-${run.id}`,
          day: run.day,
          runs: slots.slice(i, j).map((x) => x.run!),
        })
        i = j
        continue
      }
    }
    out.push({ type: "run", key: run.id, day: run.day, run })
    i++
  }
  return out
}

function headOf(e: Entry) {
  if (e.type === "fold") {
    const first = e.runs[e.runs.length - 1]?.day
    const last = e.runs[0]?.day
    if (first && last && first !== last)
      return `${dayMonth(first)} to ${dayMonth(last)}`
  }
  if (e.day === localToday()) return `Today, ${dayLabel(e.day)}`
  if (e.day === addDays(localToday(), -1))
    return `Yesterday, ${dayLabel(e.day)}`
  return dayLabel(e.day)
}

const rowGrid = "grid grid-cols-[3rem_1.25rem_minmax(0,1fr)] gap-x-2.5"
const timeCell =
  "pt-[0.4375rem] text-right text-xs leading-5 text-muted-foreground num"
const entryBtn =
  "grid w-full grid-cols-[minmax(0,1fr)_4.5rem_3.25rem] items-start gap-x-3 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-muted/60"

function Node({ children }: { children: React.ReactNode }) {
  return (
    <span className="relative z-10 flex size-5 items-center justify-center rounded-full bg-background">
      {children}
    </span>
  )
}

function FeedRun({
  run,
  onOpen,
  onRetry,
}: {
  run: Run
  onOpen: (r: Run) => void
  onRetry?: (r: Run) => void
}) {
  const open = run.status === "failed" || run.status === "waiting"
  return (
    <div data-feed-entry={run.id} className={rowGrid}>
      <span className={timeCell}>{run.time}</span>
      <span className="pt-[0.4375rem]">
        <Node>
          <StatusIcon status={run.status} />
        </Node>
      </span>
      <div className="min-w-0 pb-1">
        <button
          type="button"
          data-run={run.id}
          onClick={() => onOpen(run)}
          className={cn(entryBtn, focusRing)}
        >
          <span className="min-w-0">
            <span
              className={cn(
                "block truncate text-[0.8125rem] leading-5 font-medium",
                run.status === "failed" && "text-destructive"
              )}
            >
              {run.summary}
            </span>
            <span className="block truncate text-xs leading-5 text-muted-foreground num">
              <span className={stateTone[run.status]}>
                {stateWord[run.status]}
              </span>
              <Sep />
              <span className="font-mono">#{run.n}</span>
              <Sep />
              {run.title}
            </span>
          </span>
          <span className="pt-px text-right text-[0.8125rem] leading-5 text-muted-foreground num">
            {durOf(run)}
          </span>
          <span className="pt-px text-right text-[0.8125rem] leading-5 text-muted-foreground num">
            {run.cost}
          </span>
        </button>
        {open && (
          <div className="mt-1 mb-1.5 ml-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-3 py-2.5 text-[0.8125rem] leading-5">
            {run.status === "failed" && run.fail ? (
              <>
                <span className="min-w-0 flex-1">
                  <span className="text-muted-foreground">
                    Step {run.fail.step}
                  </span>{" "}
                  <span className="font-mono text-xs font-medium">
                    {run.fail.tool}
                  </span>{" "}
                  <span className="text-muted-foreground">
                    {run.fail.message}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => (onRetry ?? onOpen)(run)}
                >
                  <RotateCcwIcon />
                  Retry from step {run.fail.step}
                </Button>
              </>
            ) : (
              <>
                <span className="min-w-0 flex-1 text-muted-foreground">
                  The run waits for your answer. It uses no tokens while it
                  waits.
                </span>
                <Button size="sm" onClick={() => onOpen(run)}>
                  Review
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function FeedFold({ runs, onOpen }: { runs: Run[]; onOpen: (r: Run) => void }) {
  const [userOpen, setUserOpen] = React.useState(false)
  const open = userOpen
  const newest = runs[0]
  const oldest = runs[runs.length - 1]
  if (!newest || !oldest) return null
  const secs = runs.reduce((s, r) => s + r.secs, 0)
  const cost = newest.cost.startsWith("$")
    ? `$${runs.reduce((s, r) => s + parseFloat(r.cost.slice(1)), 0).toFixed(2)}`
    : ""
  const sameDay = newest.day === oldest.day
  return (
    <div data-feed-fold className={rowGrid}>
      <span className={timeCell}>{sameDay ? newest.time : ""}</span>
      <span className="pt-[0.4375rem]">
        <Node>
          <LayersIcon className="size-4 text-pass" />
        </Node>
      </span>
      <div className="min-w-0 pb-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setUserOpen(!open)}
          className={cn(entryBtn, focusRing)}
        >
          <span className="min-w-0">
            <span className="flex items-center gap-1 text-[0.8125rem] leading-5 font-medium">
              {runs.length} runs, {newest.fold}
              <ChevronRightIcon
                className={cn(
                  "size-3.5 text-muted-foreground transition-transform",
                  open && "rotate-90"
                )}
              />
            </span>
            <span className="block truncate text-xs leading-5 text-muted-foreground num">
              All passed
              <Sep />
              <span className="font-mono">#{oldest.n}</span> to{" "}
              <span className="font-mono">#{newest.n}</span>
              <Sep />
              {sameDay ? `${oldest.time} to ${newest.time}` : "one each day"}
            </span>
          </span>
          <span className="pt-px text-right text-[0.8125rem] leading-5 text-muted-foreground num">
            {fmtDur(secs)}
          </span>
          <span className="pt-px text-right text-[0.8125rem] leading-5 text-muted-foreground num">
            {cost}
          </span>
        </button>
        {open && (
          <div className="mt-1 mb-1.5 ml-2.5 divide-y overflow-hidden rounded-lg border">
            {runs.map((r) => (
              <RunLine key={r.id} run={r} onOpen={onOpen} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** The Runs tab: an overview, then the feed. The feed scrolls inside the tab. */
export function RunsArea({
  agent,
  runs,
  onOpen,
  onRetry,
  missed = [],
  footer,
  className,
}: RunsAreaProps) {
  const missedDays = missed.filter((m) => m.agent === agent.id)
  const [filter, setFilter] = React.useState<Filter>("all")

  if (runs.length === 0) {
    return (
      <p className="text-[0.8125rem] leading-5 text-muted-foreground">
        This agent has no runs yet.
      </p>
    )
  }

  const slots = slotsOf(runs, missedDays)
  const visible = slots.filter((s) =>
    filter === "all"
      ? true
      : filter === "missed"
        ? !!s.miss
        : s.run?.status === filter
  )
  const entries = buildFeed(visible)
  return (
    <div
      data-slot="runs-area"
      className={cn("flex h-full min-h-0 flex-col", className)}
    >
      <div className="shrink-0">
        <StatsOnly
          runs={runs}
          missedDays={missedDays}
          filter={filter}
          onFilter={setFilter}
        />
      </div>
      <div
        data-slot="runs-feed"
        className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-xl border"
      >
        <div className="relative px-3 py-3 before:absolute before:inset-y-3 before:left-[calc(0.75rem+3rem+0.625rem+0.625rem-0.5px)] before:w-px before:bg-border">
          {entries.length === 0 && (
            <p className="relative z-10 bg-background px-2.5 py-1 text-[0.8125rem] leading-5 text-muted-foreground">
              No run matches this filter.
            </p>
          )}
          {entries.map((e, idx) => {
            const head = headOf(e)
            const before = entries[idx - 1]
            const showHead = !before || head !== headOf(before)
            return (
              <React.Fragment key={e.key}>
                {showHead && (
                  <div className={cn(rowGrid, "pt-3 pb-1 first:pt-0")}>
                    <span />
                    <span className="flex justify-center pt-1.5">
                      <span className="relative z-10 size-1.5 rounded-full bg-foreground/40 ring-4 ring-background" />
                    </span>
                    <span className="px-2.5 text-xs leading-5 font-medium text-muted-foreground">
                      {head}
                    </span>
                  </div>
                )}
                {e.type === "run" && (
                  <FeedRun run={e.run} onOpen={onOpen} onRetry={onRetry} />
                )}
                {e.type === "fold" && (
                  <FeedFold runs={e.runs} onOpen={onOpen} />
                )}
                {e.type === "missed" && (
                  <div className={rowGrid}>
                    <span className={timeCell}>{e.miss.time}</span>
                    <span className="pt-[0.4375rem]">
                      <Node>
                        <PowerOffIcon className="size-4 text-muted-foreground" />
                      </Node>
                    </span>
                    <div
                      data-feed-missed={e.key}
                      className="mb-1 min-w-0 rounded-lg px-2.5 py-1.5 text-[0.8125rem] leading-5"
                    >
                      <span className="block font-medium">
                        No run. The schedule was missed
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {e.miss.why}
                      </span>
                    </div>
                  </div>
                )}
              </React.Fragment>
            )
          })}
          {footer}
        </div>
      </div>
    </div>
  )
}

const SKELETON_ROWS = [
  ["w-3/5", "w-2/5"],
  ["w-2/5", "w-1/3"],
  ["w-1/2", "w-2/5"],
  ["w-2/5", "w-1/4"],
  ["w-3/5", "w-1/3"],
  ["w-1/3", "w-1/4"],
]

/**
 * The feed while its first page loads. It uses the grid, the paddings and the
 * timeline line of the real feed, so the rows do not move when the runs come.
 */
export function FeedSkeleton({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="flex h-7 shrink-0 items-center gap-1.5">
        {["w-15", "w-18"].map((width) => (
          <Skeleton key={width} className={cn("h-7 rounded-full", width)} />
        ))}
      </div>
      <div className="mt-3 min-h-0 flex-1 overflow-hidden rounded-xl border">
        <div className="relative px-3 py-3 before:absolute before:inset-y-3 before:left-[calc(0.75rem+3rem+0.625rem+0.625rem-0.5px)] before:w-px before:bg-border">
          <div className={rowGrid}>
            <span />
            <span className="flex justify-center pt-1.5">
              <span className="relative z-10 size-1.5 rounded-full bg-foreground/40 ring-4 ring-background" />
            </span>
            <span className="flex h-5 items-center px-2.5">
              <Skeleton className="h-3 w-28" />
            </span>
          </div>
          {SKELETON_ROWS.map(([title, line], row) => (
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
                <div className={cn(entryBtn, "hover:bg-transparent")}>
                  <span className="grid">
                    <span className="flex h-5 items-center">
                      <Skeleton className={cn("h-3.5", title)} />
                    </span>
                    <span className="flex h-5 items-center">
                      <Skeleton className={cn("h-3", line)} />
                    </span>
                  </span>
                  <span className="flex h-5 justify-end pt-px">
                    <Skeleton className="mt-1 h-3.5 w-11" />
                  </span>
                  <span className="flex h-5 justify-end pt-px">
                    <Skeleton className="mt-1 h-3.5 w-9" />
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
