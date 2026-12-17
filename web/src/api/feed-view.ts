import { formatDuration } from "@jrnxf/agents/chat/client"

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
// and its follow-ups and retries. The service pages by thread in the order of
// the feed, puts the missed slots in place, cuts the threads to the view and
// the filters and counts each group. This file gives each entry its day and
// its words, puts the entries of several pages in their groups, and holds
// the rules of the filter tokens.
import type {
  ApiThread,
  ApiThreadEntry,
  ApiThreadGroup,
  ApiThreadGroupBy,
  ApiThreadNeed,
  ApiThreadOrder,
  ApiThreadPullRequest,
  ApiThreadSection,
  ApiThreadStatus,
  ApiThreadView,
  ApiThreadWhere,
} from "@platform/http/api-types"

export type ThreadItem = {
  kind: "thread"
  /** The key of the group of the entry, from the service. */
  group: string
  /** The chain: the id of the first run. The thread page is /threads/<key>. */
  key: string
  title: string
  /** A title call works on a thread with no title of its own yet. */
  titlePending: boolean
  agent: string
  /** The hue of the agent tag, from 0 to 359. */
  agentHue: number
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
  /** Why the thread needs the owner, from the service. Null when it does not. */
  need: ApiThreadNeed | null
  /** The section of the sidebar, from the service. */
  section: ApiThreadSection
  /** The end of the snooze, while the thread is snoozed. */
  snoozedUntil: string | null
  /** The repository and branch of the thread, or its agent and trigger. */
  where: ApiThreadWhere
  pullRequest: ApiThreadPullRequest | null
  /** Why the newest run waits in the queue. Null when it is not queued. */
  queuedReason: string | null
}

export type MissedItem = {
  kind: "missed"
  group: string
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

export function toThreadItem(
  thread: ApiThread,
  nowMs: number,
  group = "all",
): ThreadItem {
  const { run } = thread
  return {
    kind: "thread",
    group,
    key: thread.chain,
    title: thread.title,
    titlePending: thread.titlePending,
    agent: run.agentId,
    agentHue: thread.agentHue,
    day: localDay(new Date(run.createdAt)),
    at: Date.parse(run.createdAt),
    lastAt: run.endedAt ?? run.startedAt ?? run.createdAt,
    run: toViewRun(run, nowMs),
    runs: thread.runs,
    cost: formatCost(thread.costUsd),
    endedMs: thread.endedMs,
    needsYou: thread.needsYou,
    need: thread.need,
    section: thread.section,
    snoozedUntil: thread.snoozedUntil,
    where: thread.where,
    pullRequest: thread.pullRequest,
    queuedReason: thread.queuedReason,
  }
}

/**
 * The entries of the loaded pages, in the order of the service. A thread
 * shows once: a new run can move it to the first page while an older page
 * still holds it, so the first place wins.
 */
export function toFeedItems(
  entries: readonly ApiThreadEntry[],
  nowMs: number = Date.now(),
): FeedItem[] {
  const seen = new Set<string>()
  return entries
    .flatMap((entry) => toFeedItem(entry, nowMs))
    .filter((item) => {
      if (seen.has(item.key)) return false
      seen.add(item.key)
      return true
    })
}

function toFeedItem(entry: ApiThreadEntry, nowMs: number): FeedItem[] {
  if (entry.kind === "thread") {
    return [toThreadItem(entry.thread, nowMs, entry.group)]
  }
  // The entry sits at the start of the service that found the slots. A
  // skipped slot sits at the time of the slot.
  const found = new Date(entry.missed.to)
  const count = entry.missed.slotCount
  const place = {
    kind: "missed" as const,
    group: entry.group,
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

/* ------------------------------------------------------------------
   The groups of the feed.
------------------------------------------------------------------ */

export const statusLabel: Record<ApiThreadStatus, string> = {
  "needs-you": "Needs you",
  running: "Running",
  queued: "Queued",
  failed: "Failed",
  succeeded: "Passed",
  cancelled: "Cancelled",
  missed: "Missed",
}

/** The statuses in the order of their groups. */
export const statusOrder: ApiThreadStatus[] = [
  "needs-you",
  "running",
  "queued",
  "failed",
  "succeeded",
  "cancelled",
  "missed",
]

export function isThreadStatus(value: string): value is ApiThreadStatus {
  return statusOrder.some((status) => status === value)
}

/** One group of rows under a head. The counts cover every page. */
export type FeedSection = {
  key: string
  /** Null with no grouping: the rows have no head. */
  head: string | null
  /** The status of a status group, for its icon. */
  status: ApiThreadStatus | null
  /** An agent group shows its id in the mono font. */
  mono: boolean
  count: number
  /** "median 2m 14s · $1.23". Empty with nothing to sum. */
  summary: string
  items: FeedItem[]
}

/** "median 2m 14s · $1.23": the median time of the ended threads, the cost. */
export function groupSummary(group: ApiThreadGroup | undefined): string {
  if (group === undefined) return ""
  const parts = [
    group.medianMs === null
      ? null
      : `median ${formatDuration(group.medianMs / 1000)}`,
    group.costUsd > 0 ? formatCost(group.costUsd) : null,
  ]
  return parts.filter((part) => part !== null).join(" · ")
}

/**
 * The groups of the loaded entries. The service gives the entries in the
 * order of the groups, so the entries of one group are next to each other.
 * A group shows once it has a loaded entry, with the count of all pages.
 */
export function feedSections(
  items: readonly FeedItem[],
  groups: readonly ApiThreadGroup[],
  groupBy: ApiThreadGroupBy,
  today: string,
): FeedSection[] {
  const stats = new Map(groups.map((group) => [group.key, group]))
  const sections: FeedSection[] = []
  for (const item of items) {
    const last = sections.at(-1)
    if (last?.key === item.group) {
      last.items.push(item)
      continue
    }
    const group = stats.get(item.group)
    sections.push({
      key: item.group,
      head: headOf(item.group, groupBy, today),
      status:
        groupBy === "status" && isThreadStatus(item.group) ? item.group : null,
      mono: groupBy === "agent",
      count: group?.count ?? 0,
      summary: groupSummary(group),
      items: [item],
    })
  }
  // An entry that a live change moved can make a second run of one group.
  // The counts come from the service, so only the rows join.
  const joined = new Map<string, FeedSection>()
  for (const section of sections) {
    const first = joined.get(section.key)
    if (first) first.items.push(...section.items)
    else joined.set(section.key, section)
  }
  return [...joined.values()].map((section) => ({
    ...section,
    count: Math.max(section.count, section.items.length),
  }))
}

function headOf(
  key: string,
  groupBy: ApiThreadGroupBy,
  today: string,
): string | null {
  switch (groupBy) {
    case "status":
      return isThreadStatus(key) ? statusLabel[key] : key
    case "day":
      return dayHead(key, today)
    case "agent":
      return key
    case "none":
      return null
  }
}

/* ------------------------------------------------------------------
   The views, the filters and the display of the feed.
------------------------------------------------------------------ */

export const feedViews: { view: ApiThreadView; label: string }[] = [
  { view: "all", label: "All runs" },
  { view: "needs-you", label: "Needs you" },
  { view: "failed", label: "Failed" },
  { view: "pull-request", label: "With a pull request" },
]

export type FeedField = "status" | "agent" | "trigger"

/** One token: a field, its values, and "is" or "is not". */
export type FeedFilter = { field: FeedField; values: string[]; not: boolean }

export const fieldLabel: Record<FeedField, string> = {
  status: "Status",
  agent: "Agent",
  trigger: "Trigger",
}

// The trigger of the first run of a thread. A retry and a follow-up are
// never first.
export const triggerLabel: Record<string, string> = {
  schedule: "Schedule",
  webhook: "Webhook",
  manual: "Manual",
  ticket: "Ticket",
}

/** The words of one value of a field. */
export function valueLabel(field: FeedField, value: string): string {
  if (field === "status")
    return isThreadStatus(value) ? statusLabel[value] : value
  if (field === "trigger") return triggerLabel[value] ?? value
  return value
}

/** "is", "is not", "is any of" or "is not any of". */
export function operatorLabel(filter: Pick<FeedFilter, "values" | "not">) {
  if (filter.values.length > 1)
    return filter.not ? "is not any of" : "is any of"
  return filter.not ? "is not" : "is"
}

/** The values of a token: their words, or "3 values" past two. */
export function valuesLabel(filter: FeedFilter): string {
  if (filter.values.length > 2) return `${filter.values.length} values`
  return filter.values
    .map((value) => valueLabel(filter.field, value))
    .join(", ")
}

/**
 * Adds a value to the token of its field, or takes it out. A field has one
 * token. A token with no value left goes.
 */
export function toggleValue(
  filters: readonly FeedFilter[],
  field: FeedField,
  value: string,
): FeedFilter[] {
  const found = filters.find((filter) => filter.field === field)
  if (found === undefined) {
    return [...filters, { field, values: [value], not: false }]
  }
  const values = found.values.includes(value)
    ? found.values.filter((item) => item !== value)
    : [...found.values, value]
  return values.length === 0
    ? filters.filter((filter) => filter !== found)
    : filters.map((filter) =>
        filter === found ? { ...filter, values } : filter,
      )
}

/** What the feed shows: the view, the filters, the groups and the order. */
export type FeedQuery = {
  view: ApiThreadView
  filters: FeedFilter[]
  groupBy: ApiThreadGroupBy
  order: ApiThreadOrder
}

/** How the rows show. It changes no data, so it stays in the browser. */
export type FeedDisplay = {
  groupBy: ApiThreadGroupBy
  order: ApiThreadOrder
  /** The cost of each row. */
  cost: boolean
  /** The median time and the cost on each group head. */
  summary: boolean
}

export const defaultDisplay: FeedDisplay = {
  groupBy: "status",
  order: "newest",
  cost: true,
  summary: true,
}

/**
 * The query of a display. `agent` is the agent of the agent page, or "" for
 * the feed of all agents. The agent page has no agent groups.
 */
export function feedQueryOf(
  display: FeedDisplay,
  agent: string,
  view: ApiThreadView = "all",
  filters: FeedFilter[] = [],
): FeedQuery {
  const groupBy =
    agent !== "" && display.groupBy === "agent" ? "status" : display.groupBy
  return { view, filters, groupBy, order: display.order }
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
