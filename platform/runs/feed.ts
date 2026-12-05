// The run feed of one agent (spec 5.3, 7). A pure function turns the runs and
// the missed slots into entries and counts. The route reads the data and calls
// it, so most tests need no database.

import type {
  ApiFeedCounts,
  ApiFeedEntry,
  ApiFeedFilter,
  ApiMissedSlots,
  ApiRun,
} from "../http/api-types"

export const feedFilters = [
  "all",
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
  "missed",
] as const satisfies readonly ApiFeedFilter[]

/** Three passed runs in a row with one fold label fold into one entry. */
export const foldMinimum = 3

// The service stores no cause for a queued run. The executor knows when a run
// waits for the room of its sandbox. Else the cause is a free slot or the
// budget (assumption A9), so this reason names both.
export const queuedReason = "Waits for a free slot or for budget."

/** The filter of a query value. Null for a value that is not a filter. */
export function parseFeedFilter(value: string | null): ApiFeedFilter | null {
  if (value === null || value === "") return "all"
  return feedFilters.find((filter) => filter === value) ?? null
}

export function missedReason(entry: ApiMissedSlots): string {
  if (entry.cause === "skipped") {
    return "The owner skipped this slot on the Schedule screen."
  }
  const slots = `${entry.slotCount} ${entry.slotCount === 1 ? "slot" : "slots"}`
  return `The service was down. ${slots} fell outside the catch-up window.`
}

export function emptyCounts(): ApiFeedCounts {
  return {
    all: 0,
    queued: 0,
    running: 0,
    waiting: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    missed: 0,
  }
}

export type FeedInput = {
  /** The runs of one agent. Order does not matter. */
  runs: readonly ApiRun[]
  /** The missed entries of the same agent. */
  missed: readonly ApiMissedSlots[]
  filter: ApiFeedFilter
  /**
   * Counts over more than these runs, such as all runs of the agent when the
   * runs are one page. Without it the counts come from `runs` and `missed`.
   */
  counts?: ApiFeedCounts
  /** Why a queued run waits, when the service knows more than the default. */
  queuedReasonOf?: (runId: string) => string | undefined
}

export type Feed = { entries: ApiFeedEntry[]; counts: ApiFeedCounts }

type Timed = { at: number; entry: ApiFeedEntry; number: number }

function timeOf(iso: string) {
  return Date.parse(iso)
}

/**
 * Builds the feed, newest first. A run sits at its creation time. A missed
 * entry sits at the start of the service that found the slots. The newest
 * entry always stands alone and never starts a fold. Folding runs
 * first over the whole feed, then the filter cuts the entries. So a filter
 * never changes which runs a fold holds. A fold has the state `succeeded`.
 * Each run counts once in the counts, also inside a fold. `missed` counts
 * entries, not slots.
 */
export function buildFeed(input: FeedInput): Feed {
  const timed: Timed[] = [
    ...input.runs.map((run) => ({
      at: timeOf(run.createdAt),
      number: run.number,
      entry: (run.state === "queued"
        ? {
            kind: "queued",
            run,
            reason: input.queuedReasonOf?.(run.id) ?? queuedReason,
          }
        : { kind: "run", run }) as ApiFeedEntry,
    })),
    ...input.missed.map((entry) => ({
      at: timeOf(entry.to),
      number: Number.MAX_SAFE_INTEGER,
      entry: {
        kind: "missed",
        missed: entry,
        reason: missedReason(entry),
      } as ApiFeedEntry,
    })),
  ].sort((a, b) => b.at - a.at || b.number - a.number)

  const folded = fold(timed.map((item) => item.entry))
  const entries = folded.filter((entry) => matches(entry, input.filter))
  return { entries, counts: input.counts ?? countOf(input.runs, input.missed) }
}

// A fold holds the runs of one agent. A feed of several agents shows runs of
// two agents in a row, and they never fold together. A run that found
// something (warn or alert) folds only with runs of its own level, so a stack
// of quiet runs never hides it.
function foldKey(entry: ApiFeedEntry): string | null {
  if (
    entry.kind !== "run" ||
    entry.run.state !== "succeeded" ||
    !entry.run.foldLabel
  ) {
    return null
  }
  const level = entry.run.resultLevel ?? "ok"
  return `${entry.run.agentId}\u0000${entry.run.foldLabel}\u0000${level}`
}

function fold(entries: ApiFeedEntry[]): ApiFeedEntry[] {
  const out: ApiFeedEntry[] = []
  let index = 0
  while (index < entries.length) {
    const start = entries[index]
    // The newest run of a fold leads it, so the feed shows its own time and
    // cost in the fold header.
    const label = start ? foldKey(start) : null
    let end = index + 1
    if (label !== null) {
      while (end < entries.length) {
        const next = entries[end]
        if (!next || foldKey(next) !== label) break
        end++
      }
    }
    if (label !== null && end - index >= foldMinimum) {
      const runs = entries
        .slice(index, end)
        .flatMap((entry) => (entry.kind === "run" ? [entry.run] : []))
      const first = runs[0]
      out.push({ kind: "fold", label: first?.foldLabel ?? label, runs })
      index = end
    } else if (start) {
      out.push(start)
      index++
    }
  }
  return out
}

function matches(entry: ApiFeedEntry, filter: ApiFeedFilter): boolean {
  if (filter === "all") return true
  switch (entry.kind) {
    case "missed":
      return filter === "missed"
    case "fold":
      return filter === "succeeded"
    case "queued":
    case "run":
      return entry.run.state === filter
  }
}

function countOf(
  runs: readonly ApiRun[],
  missed: readonly ApiMissedSlots[]
): ApiFeedCounts {
  const counts = emptyCounts()
  counts.all = runs.length
  counts.missed = missed.length
  for (const run of runs) counts[run.state]++
  return counts
}
