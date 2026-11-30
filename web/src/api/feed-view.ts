// What the run feed shows, from the `feed` and the `counts` of
// GET /api/agents/:id/runs. The service folds the runs, adds the missed slots
// and cuts the entries to the filter. This file only gives each entry its
// day, its time and its words, and puts the entries of several pages in one
// order.
import type {
  ApiFeedCounts,
  ApiFeedEntry,
  ApiFeedFilter,
  ApiRun,
} from "@platform/http/api-types"

import {
  addDays,
  dayLabel,
  dayMonth,
  fmtDur,
  formatCost,
  localDay,
  localTime,
  startedLabel,
  toViewRun,
  type Run,
} from "./view"

type Placed = {
  /** A stable key for the list. */
  key: string
  agent: string
  /** Calendar day, YYYY-MM-DD, and time, HH:MM, in the zone of the browser. */
  day: string
  time: string
  /** The place of the entry in the feed, as the service sets it. */
  at: number
}

export type FeedItem =
  | (Placed & { kind: "run"; run: Run })
  // A queued run looks like a scheduled entry with its reason (assumption A9).
  | (Placed & { kind: "queued"; run: Run; reason: string })
  | (Placed & {
      kind: "fold"
      label: string
      /** Newest first. */
      runs: Run[]
      /** The day of the oldest run. The fold can span several days. */
      firstDay: string
      /**
       * When its runs were: "07:00 to 07:40" on one day, "one each day" with
       * one run on each day. Empty for any other spread.
       */
      span: string
      /** The sum of the durations and of the costs of its runs. */
      dur: string
      cost: string
    })
  | (Placed & {
      kind: "missed"
      /** "skipped" when the owner skipped the slot. */
      cause: "down" | "skipped"
      title: string
      reason: string
    })

/**
 * The entries of the loaded pages, newest first. Each page is in order. The
 * missed entries come with the first page only, so an older page can hold
 * runs that are newer than one of them. The sort puts each entry at its
 * time, and it keeps the order of the service for two entries of one time.
 */
export function toFeedItems(
  entries: readonly ApiFeedEntry[],
  nowMs: number = Date.now()
): FeedItem[] {
  return entries
    .flatMap((entry) => toFeedItem(entry, nowMs))
    .sort((a, b) => b.at - a.at)
}

function foldSpan(runs: readonly Run[]): string {
  const newest = runs[0]
  const oldest = runs[runs.length - 1]
  if (!newest || !oldest) return ""
  if (newest.day === oldest.day) return `${oldest.time} to ${newest.time}`
  const days = new Set(runs.map((run) => run.day))
  return days.size === runs.length ? "one each day" : ""
}

/**
 * A run as the feed draws it. The service pages the feed by `createdAt`, so
 * the sort and the day head come from `createdAt`. A run that starts after
 * midnight stays on the day that it was queued. The shown time stays the
 * start time, as the spec asks.
 */
function toFeedRun(run: ApiRun, nowMs: number): Run {
  return { ...toViewRun(run, nowMs), day: localDay(new Date(run.createdAt)) }
}

function toFeedItem(entry: ApiFeedEntry, nowMs: number): FeedItem[] {
  switch (entry.kind) {
    case "run":
    case "queued": {
      const run = toFeedRun(entry.run, nowMs)
      const placed = {
        key: run.id,
        agent: run.agent,
        day: run.day,
        time: run.time,
        at: Date.parse(entry.run.createdAt),
        run,
      }
      return entry.kind === "run"
        ? [{ kind: "run", ...placed }]
        : [{ kind: "queued", ...placed, reason: entry.reason }]
    }
    case "fold": {
      const runs = entry.runs.map((run) => toFeedRun(run, nowMs))
      const newest = runs[0]
      const oldest = runs[runs.length - 1]
      const first = entry.runs[0]
      if (!newest || !oldest || !first) return []
      return [
        {
          kind: "fold",
          key: `fold-${newest.id}`,
          agent: newest.agent,
          day: newest.day,
          time: newest.time,
          at: Date.parse(first.createdAt),
          label: entry.label,
          runs,
          firstDay: oldest.day,
          span: foldSpan(runs),
          dur: fmtDur(runs.reduce((sum, run) => sum + run.secs, 0)),
          cost: formatCost(
            entry.runs.reduce((sum, run) => sum + run.costUsd, 0)
          ),
        },
      ]
    }
    case "missed": {
      // The entry sits at the start of the service that found the slots. A
      // skipped slot sits at the time of the slot.
      const found = new Date(entry.missed.to)
      const count = entry.missed.slotCount
      const place = {
        kind: "missed" as const,
        key: `missed-${entry.missed.id}`,
        agent: entry.missed.agentId,
        day: localDay(found),
        time: localTime(found),
        at: found.getTime(),
      }
      if (entry.missed.cause === "skipped") {
        const set = new Date(entry.missed.from)
        return [
          {
            ...place,
            cause: "skipped",
            title: "Skipped by you",
            reason: `Skip set ${startedLabel(localDay(set), localTime(set), localDay(found))} on the Schedule screen.`,
          },
        ]
      }
      return [
        {
          ...place,
          cause: "down",
          title:
            count === 1
              ? "No run. The schedule was missed"
              : `No runs. The schedule was missed ${count} times`,
          reason: entry.reason,
        },
      ]
    }
  }
}

/**
 * The head of the day of an entry: "Today, Fri 27 Nov", "Yesterday, Thu 26
 * Nov", "Wed 25 Nov". A fold over several days has their range.
 */
export function feedHead(item: FeedItem, today: string): string {
  if (item.kind === "fold" && item.firstDay !== item.day) {
    return `${dayMonth(item.firstDay)} to ${dayMonth(item.day)}`
  }
  if (item.day === today) return `Today, ${dayLabel(item.day)}`
  if (item.day === addDays(today, -1)) return `Yesterday, ${dayLabel(item.day)}`
  return dayLabel(item.day)
}

export type FeedChip = { filter: ApiFeedFilter; count: number; label: string }

const CHIPS: [ApiFeedFilter, string][] = [
  ["succeeded", "passed"],
  ["failed", "failed"],
  ["waiting", "waiting"],
  ["running", "live"],
  ["queued", "queued"],
  ["cancelled", "cancelled"],
  ["missed", "missed"],
]

/**
 * The counts above the feed. The count of all runs always shows. Another
 * count shows when it is not zero, or when it is the filter of the feed.
 */
export function feedChips(
  counts: ApiFeedCounts,
  active: ApiFeedFilter
): FeedChip[] {
  return [
    {
      filter: "all",
      count: counts.all,
      label: counts.all === 1 ? "run" : "runs",
    },
    ...CHIPS.filter(([filter]) => counts[filter] > 0 || filter === active).map(
      ([filter, label]) => ({ filter, count: counts[filter], label })
    ),
  ]
}

/**
 * The parts of the line at the right of the counts: the median length of the
 * runs that passed or failed, and the sum of their cost. `complete` is false
 * when older runs are not loaded, and the line then says what it covers. No
 * finished run gives no part.
 */
export function feedSummary(
  runs: readonly ApiRun[],
  complete: boolean
): string[] {
  const done = runs.filter(
    (run) => run.state === "succeeded" || run.state === "failed"
  )
  if (done.length === 0) return []
  const lengths = done
    .flatMap((run) =>
      run.startedAt && run.endedAt
        ? [(Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000]
        : []
    )
    .sort((a, b) => a - b)
  const median = lengths[Math.floor(lengths.length / 2)]
  const cost = formatCost(done.reduce((sum, run) => sum + run.costUsd, 0))
  return [
    median === undefined ? "" : `median ${fmtDur(Math.round(median))}`,
    complete ? `${cost} in total` : `${cost} in the newest ${runs.length} runs`,
  ].filter(Boolean)
}
