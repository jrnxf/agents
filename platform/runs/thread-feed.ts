// The pure parts of the thread feed: where a missed entry goes, and the counts
// of the filter menus. The database gives the threads in the order of the
// feed. A missed entry is not a thread, so the service puts it in place here.

import {
  compareGroups,
  type FieldFilter,
  type ThreadFacetRow,
  type ThreadFilters,
  type ThreadGroupBy,
  type ThreadOrder,
  type ThreadView,
} from "../db/threads"

import type {
  ApiMissedSlots,
  ApiThreadFacets,
  ApiThreadStatus,
} from "../http/api-types"

/** What the service needs to place an entry: its group and its time. */
export type Place = { group: string; ms: number }

export type FeedShape = {
  view: ThreadView
  filters: ThreadFilters
  groupBy: ThreadGroupBy
  order: ThreadOrder
  timeZone: string
}

function allows<T extends string>(
  filter: FieldFilter<T> | undefined,
  value: string,
): boolean {
  if (filter === undefined) return true
  const found = filter.values.some((item) => item === value)
  return filter.not ? !found : found
}

/** The status filter with `missed`, which the database does not know. */
export type StatusFilter = FieldFilter<ApiThreadStatus>

/**
 * True when a missed entry shows: in the `all` view, as a schedule trigger
 * of its agent, with the status `missed`.
 */
export function missedShows(
  missed: ApiMissedSlots,
  view: ThreadView,
  filters: ThreadFilters,
  status: StatusFilter | undefined,
): boolean {
  return (
    view === "all" &&
    allows(status, "missed") &&
    allows(filters.agent, missed.agentId) &&
    allows(filters.trigger, "schedule")
  )
}

/** "2026-12-07": the calendar day of a time in an IANA zone. */
export function dayIn(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ms)
}

/** True when the zone is one that the service knows. */
export function isTimeZone(value: string): boolean {
  try {
    // oxlint-disable-next-line no-new -- the constructor throws a RangeError for an unknown zone, and that throw is the check
    new Intl.DateTimeFormat("en", { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** The group and the time of a missed entry, at the start of the service. */
export function missedPlace(
  missed: ApiMissedSlots,
  shape: Pick<FeedShape, "groupBy" | "timeZone">,
): Place {
  const ms = Date.parse(missed.to)
  const group =
    shape.groupBy === "status"
      ? "missed"
      : shape.groupBy === "agent"
        ? missed.agentId
        : shape.groupBy === "day"
          ? dayIn(ms, shape.timeZone)
          : "all"
  return { group, ms }
}

/**
 * The order of two places in the feed, as the SQL sort gives it. The day
 * groups follow the time, so only the status and agent groups compare keys.
 */
export function comparePlaces(
  shape: Pick<FeedShape, "groupBy" | "order">,
  a: Place,
  b: Place,
): number {
  const groups =
    shape.groupBy === "status" || shape.groupBy === "agent"
      ? compareGroups(shape.groupBy, shape.order, a.group, b.group)
      : 0
  if (groups !== 0) return groups
  return shape.order === "newest" ? b.ms - a.ms : a.ms - b.ms
}

/**
 * Puts each missed entry on the page that holds its place: after the cursor
 * of the page before, and up to the last thread of this page. The last page
 * takes the rest. A missed entry goes before a thread of the same place.
 */
export function pageOfMissed<T extends { place: Place }>(
  shape: Pick<FeedShape, "groupBy" | "order">,
  threads: readonly T[],
  missed: readonly T[],
  after: Place | undefined,
  lastPage: boolean,
): T[] {
  const last = threads.at(-1)?.place
  const mine = missed.filter(
    (item) =>
      (after === undefined || comparePlaces(shape, item.place, after) > 0) &&
      (lastPage ||
        last === undefined ||
        comparePlaces(shape, item.place, last) <= 0),
  )
  return [
    ...mine.map((item) => ({ item, missed: true })),
    ...threads.map((item) => ({ item, missed: false })),
  ]
    .toSorted(
      (a, b) =>
        comparePlaces(shape, a.item.place, b.item.place) ||
        Number(b.missed) - Number(a.missed),
    )
    .map((entry) => entry.item)
}

function add(record: Record<string, number>, key: string, n: number): void {
  record[key] = (record[key] ?? 0) + n
}

/**
 * The counts of the filter menus. Each field counts under the other fields,
 * not its own, so a count says what a pick of that value adds.
 */
export function facetsOf(
  rows: readonly ThreadFacetRow[],
  missed: readonly ApiMissedSlots[],
  filters: ThreadFilters,
  status: StatusFilter | undefined,
): ApiThreadFacets {
  const facets: ApiThreadFacets = { status: {}, agent: {}, trigger: {} }
  const entries = [
    ...rows.map((row) => ({
      status: row.status as string,
      agent: row.agentId,
      trigger: row.trigger as string,
      n: row.threads,
    })),
    ...missed.map((entry) => ({
      status: "missed",
      agent: entry.agentId,
      trigger: "schedule",
      n: 1,
    })),
  ]
  for (const entry of entries) {
    const byStatus = allows(status, entry.status)
    const byAgent = allows(filters.agent, entry.agent)
    const byTrigger = allows(filters.trigger, entry.trigger)
    if (byAgent && byTrigger) add(facets.status, entry.status, entry.n)
    if (byStatus && byTrigger) add(facets.agent, entry.agent, entry.n)
    if (byStatus && byAgent) add(facets.trigger, entry.trigger, entry.n)
  }
  return facets
}
