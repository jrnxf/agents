import { formatDuration } from "./duration"
import { sinceLabel } from "./repository-view"
import {
  addDays,
  dayLabel,
  formatCost,
  localDay,
  localTime,
  startedLabel,
  toViewRun,
  type Run,
} from "./view"

// What the thread feed shows, from GET /api/threads. A thread is a first run
// and its follow-ups and retries. The service pages by thread, adds the
// missed slots, cuts the threads to the filter and counts them. This file
// only gives each entry its day and its words, and puts the entries of
// several pages in one order.
import type {
  ApiThread,
  ApiThreadCounts,
  ApiThreadEntry,
  ApiThreadFilter,
  ApiThreadPullRequest,
  ThreadFeedResponse,
} from "@platform/http/api-types"

export type ThreadItem = {
  kind: "thread"
  /** The chain: the id of the first run. The thread page is /threads/<key>. */
  key: string
  title: string
  agent: string
  /** Calendar day, YYYY-MM-DD, of the newest run, in the zone of the browser. */
  day: string
  /** The place of the thread in the feed: the creation of its newest run. */
  at: number
  /** The last activity: the end of the newest run, else its start. */
  lastAt: string
  /** The newest run, which gives the state of the thread. */
  run: Run
  runs: number
  cost: string
  /** The time of the runs that ended, in ms. A live run adds its own time. */
  endedMs: number
  needsYou: boolean
  pullRequest: ApiThreadPullRequest | null
  /** Why the newest run waits in the queue. Null when it is not queued. */
  queuedReason: string | null
}

export type MissedItem = {
  kind: "missed"
  key: string
  agent: string
  day: string
  /** The clock time, HH:MM, in the zone of the browser. */
  time: string
  at: number
  /** "skipped" when the owner skipped the slot. */
  cause: "down" | "skipped"
  title: string
  reason: string
}

export type FeedItem = ThreadItem | MissedItem

export function toThreadItem(thread: ApiThread, nowMs: number): ThreadItem {
  const { run } = thread
  return {
    kind: "thread",
    key: thread.chain,
    title: thread.title,
    agent: run.agentId,
    day: localDay(new Date(run.createdAt)),
    at: Date.parse(run.createdAt),
    lastAt: run.endedAt ?? run.startedAt ?? run.createdAt,
    run: toViewRun(run, nowMs),
    runs: thread.runs,
    cost: formatCost(thread.costUsd),
    endedMs: thread.endedMs,
    needsYou: thread.needsYou,
    pullRequest: thread.pullRequest,
    queuedReason: thread.queuedReason,
  }
}

/**
 * The entries of the loaded pages, newest first. The missed entries come
 * with the first page only, so an older page can hold threads that are newer
 * than one of them. The sort puts each entry at its time, and it keeps the
 * order of the service for two entries of one time. A thread shows once: a
 * new run can move it to the first page while an older page still holds it.
 * The threads in `skip` are left out, as the pinned sections show them.
 */
export function toFeedItems(
  entries: readonly ApiThreadEntry[],
  nowMs: number = Date.now(),
  skip: ReadonlySet<string> = new Set(),
): FeedItem[] {
  const seen = new Set(skip)
  return entries
    .flatMap((entry) => toFeedItem(entry, nowMs))
    .toSorted((a, b) => b.at - a.at)
    .filter((item) => {
      if (seen.has(item.key)) return false
      seen.add(item.key)
      return true
    })
}

function toFeedItem(entry: ApiThreadEntry, nowMs: number): FeedItem[] {
  if (entry.kind === "thread") return [toThreadItem(entry.thread, nowMs)]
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

/** "Today, Fri 27 Nov", "Yesterday, Thu 26 Nov", "Wed 25 Nov". */
export function dayHead(day: string, today: string): string {
  if (day === today) return `Today, ${dayLabel(day)}`
  if (day === addDays(today, -1)) return `Yesterday, ${dayLabel(day)}`
  return dayLabel(day)
}

/** One group of rows under a head with its count. */
export type FeedSection = { key: string; head: string; items: FeedItem[] }

/**
 * The groups of the feed. With the `all` filter: "Needs you" and "Running"
 * from the pinned threads, then the other entries by day. The entries come
 * newest first, so the entries of one day are next to each other. Another
 * filter gives one flat group under the name of its count.
 */
export function feedSections(
  pinned: readonly ThreadItem[],
  items: readonly FeedItem[],
  filter: ApiThreadFilter,
  today: string,
): FeedSection[] {
  if (filter !== "all") {
    return items.length === 0
      ? []
      : [{ key: filter, head: CHIP_LABEL[filter], items: [...items] }]
  }
  const sections: FeedSection[] = [
    {
      key: "needs-you",
      head: "Needs you",
      items: pinned.filter((item) => item.needsYou),
    },
    {
      key: "running",
      head: "Running",
      items: pinned.filter((item) => !item.needsYou),
    },
  ].filter((section) => section.items.length > 0)
  for (const item of items) {
    const last = sections.at(-1)
    if (last?.key === item.day) last.items.push(item)
    else
      sections.push({
        key: item.day,
        head: dayHead(item.day, today),
        items: [item],
      })
  }
  return sections
}

export type FeedChip = {
  filter: ApiThreadFilter
  count: number
  label: string
}

const CHIP_LABEL: Record<ApiThreadFilter, string> = {
  all: "All",
  "needs-you": "Needs you",
  running: "Running",
  failed: "Failed",
  "pull-request": "With a pull request",
  queued: "Queued",
  waiting: "Waiting",
  succeeded: "Passed",
  cancelled: "Cancelled",
  missed: "Missed",
}

// "Needs you" holds each waiting thread, so waiting has no count of its
// own. Passed and cancelled threads need nothing, so they have no count.
const CHIPS: ApiThreadFilter[] = [
  "needs-you",
  "running",
  "failed",
  "pull-request",
  "queued",
  "missed",
]

/**
 * The counts above the feed. The count of all threads always shows. Another
 * count shows when it is not zero, or when it is the filter of the feed.
 */
export function feedChips(
  counts: ApiThreadCounts,
  active: ApiThreadFilter,
): FeedChip[] {
  return [
    { filter: "all", count: counts.all, label: CHIP_LABEL.all },
    ...CHIPS.filter((filter) => counts[filter] > 0 || filter === active).map(
      (filter) => ({
        filter,
        count: counts[filter],
        label: CHIP_LABEL[filter],
      }),
    ),
  ]
}

/** "8 threads · 14 runs · $2.16 in total", over all threads of the cut. */
export function feedSummary(page: ThreadFeedResponse): string[] {
  const threads = page.counts.all
  const { runs, costUsd } = page.totals
  if (threads === 0) return []
  return [
    `${threads} ${threads === 1 ? "thread" : "threads"}`,
    `${runs} ${runs === 1 ? "run" : "runs"}`,
    `${formatCost(costUsd)} in total`,
  ]
}

/** The time of all runs of a thread. A run that has not ended adds its time. */
export function threadDuration(item: ThreadItem, nowMs: number): string {
  const live = item.run.liveSince === null ? 0 : nowMs - item.run.liveSince
  const ms = item.endedMs + Math.max(0, live)
  // A thread with only a queued run has no time yet.
  return ms === 0 && item.run.status === "scheduled"
    ? ""
    : formatDuration(ms / 1000)
}

/** The time since the last activity: "now" under a minute, then "18m". */
export function sinceLast(item: ThreadItem, nowMs: number): string {
  return nowMs - Date.parse(item.lastAt) < 60_000
    ? "now"
    : sinceLabel(item.lastAt, nowMs)
}
