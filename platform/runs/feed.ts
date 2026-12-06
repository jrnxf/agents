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
 * entry sits at the start of the service that found the slots. The filter
 * cuts the entries, and the counts cover all of them. `missed` counts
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
  ].toSorted((a, b) => b.at - a.at || b.number - a.number)

  const entries = timed
    .map((item) => item.entry)
    .filter((entry) => matches(entry, input.filter))
  return { entries, counts: input.counts ?? countOf(input.runs, input.missed) }
}

function matches(entry: ApiFeedEntry, filter: ApiFeedFilter): boolean {
  if (filter === "all") return true
  switch (entry.kind) {
    case "missed":
      return filter === "missed"
    case "queued":
    case "run":
      return entry.run.state === filter
  }
}

function countOf(
  runs: readonly ApiRun[],
  missed: readonly ApiMissedSlots[],
): ApiFeedCounts {
  const counts = emptyCounts()
  counts.all = runs.length
  counts.missed = missed.length
  for (const run of runs) counts[run.state]++
  return counts
}
