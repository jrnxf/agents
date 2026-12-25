// The queries of the thread feed. A thread is a first run and its follow-ups:
// the runs that share `runs.chain`. The Runs screen lists threads, newest
// activity first, and pages them by thread, so one thread never splits
// across two pages. The state of a thread is the state of its newest run.

import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  lte,
  notInArray,
  or,
  sql,
  sum,
  type SQL,
} from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"

import { HANDOFF_OFFER_DAYS } from "../runs/handoff-offer"
import { run, type Db, type Orm } from "./pool"
import {
  approvals,
  blockedAttempts,
  runEvents,
  runs,
  runSteps,
  threads,
  threadViews,
  workspaces,
} from "./schema"
import { threadTitleOf } from "./thread-titles"

import type { RunState } from "../runs/lifecycle"
import type { TriggerKind } from "./runs"

/**
 * A preset of the feed. `needs-you`: the newest run waits for the owner, or
 * it failed after the owner last opened the thread, or a run of the thread
 * has an open handoff offer. `failed`: the newest run failed.
 * `pull-request`: a run of the thread opened a pull request.
 */
export type ThreadView = "all" | "needs-you" | "failed" | "pull-request"

/**
 * The status of a thread: `needs-you` when it needs the owner, else the
 * state of its newest run. A waiting run always needs the owner.
 */
export type ThreadStatus = Exclude<RunState, "waiting"> | "needs-you"

/** The order of the status groups. */
export const threadStatuses = [
  "needs-you",
  "running",
  "queued",
  "failed",
  "succeeded",
  "cancelled",
] as const satisfies readonly ThreadStatus[]

/**
 * The section of the sidebar that a thread sits in (needs-you sidebar, spec
 * 4.2). Each thread is in exactly one: `sectionOf` is the one rule.
 */
export type ThreadSection = "needs-you" | "working" | "snoozed" | "settled"

/** The sections in the order of the sidebar. */
export const threadSections = [
  "needs-you",
  "working",
  "snoozed",
  "settled",
] as const satisfies readonly ThreadSection[]

/** The values of one field, or with `not` every value but these. */
export type FieldFilter<T extends string> = {
  values: readonly T[]
  not: boolean
}

/** The filters of the feed. The agent and the trigger are of the first run. */
export type ThreadFilters = {
  status?: FieldFilter<ThreadStatus>
  agent?: FieldFilter<string>
  trigger?: FieldFilter<TriggerKind>
}

export type ThreadGroupBy = "status" | "day" | "agent" | "none"
export type ThreadOrder = "newest" | "oldest"

/** What the feed shows and in which order. */
export type ThreadQuery = {
  view?: ThreadView
  /** Only the threads of these sections. */
  sections?: readonly ThreadSection[]
  filters?: ThreadFilters
  groupBy?: ThreadGroupBy
  order?: ThreadOrder
  /** The IANA zone of the days. UTC by default. */
  timeZone?: string
  /** Read what the agent said for each need (`ThreadNeed.words`). */
  words?: boolean
}

/**
 * The cursor of the feed: the group, the time of the newest run and the
 * chain of the last thread of a page.
 */
export type ThreadCursor = { group: string; ms: number; chain: string }

/**
 * Why a thread needs the owner. `answer`: its newest run waits. `failed`:
 * its newest run failed after the owner last opened the thread. `host`: the
 * sandbox refused a run of it a host that no earlier run was refused, after
 * the owner last opened the thread. `offer`: a run of it has an open
 * handoff offer. The first that holds wins, so the word follows the newest
 * run: a failure after an offer reads "Failed".
 */
export type ThreadNeedKind = "answer" | "failed" | "host" | "offer"

export type ThreadNeed = {
  kind: ThreadNeedKind
  /** When the need began: the first open question, the failure, the offer. */
  since: Date
  /** The run with the open offer, for an `offer` need. */
  offer: { runId: string; agentId: string } | null
  /** The run and the refused host (`host:port`), for a `host` need. */
  host: { runId: string; name: string } | null
  /**
   * What the agent said, for the hover card of the sidebar: the open
   * question of an answer, the last message of the run that failed or that
   * offers. Only the sidebar read fills it. Else null.
   */
  words: string | null
}

/**
 * Where a thread works: the repository with its branch or pull request,
 * from a workspace, the subject of a webhook run, or the repository that a
 * run asked for. A thread with none names its agent and how its first run
 * started.
 */
export type ThreadWhere =
  | {
      kind: "repository"
      repository: string
      branch: string | null
      pullRequest: number | null
    }
  | { kind: "agent"; agentId: string; trigger: TriggerKind }

export type ThreadRow = {
  /** The id of the first run, which names the thread. */
  chain: string
  /** The key of the group of the thread in the feed. */
  group: string
  /** The creation of the newest run, in ms: the place of the thread. */
  ms: number
  /** The title of the thread: its own, else the title of the first run. */
  title: string
  /** The id of the newest run. */
  newest: string
  runs: number
  costUsd: number
  /** The time of each run that ended, from its start to its end. */
  endedMs: number
  needsYou: boolean
  /** Null when the thread does not need the owner. */
  need: ThreadNeed | null
  /** The section of the sidebar, from `sectionOf`. */
  section: ThreadSection
  /** The end of a snooze that has not ended. */
  snoozedUntil: Date | null
  where: ThreadWhere
  /** The newest pull request that a run of the thread opened. */
  pullRequest: { repository: string; number: number; branch: string } | null
}

/** The threads of one group, with their cost and their median time. */
export type ThreadGroupStats = {
  key: string
  threads: number
  costUsd: number
  /** The median time of the threads that passed or failed. */
  medianMs: number | null
}

/** The number of threads for each status, agent and trigger of a view. */
export type ThreadFacetRow = {
  status: ThreadStatus
  agentId: string
  trigger: TriggerKind
  threads: number
}

const defaultPageSize = 50
const maxPageSize = 200

/**
 * The newest run of each thread, as a WITH part. It is not a query of its
 * own: each query that uses it goes through run().
 */
function newestOf(orm: Orm) {
  const newest = orm.$with("newest").as(
    orm
      .selectDistinctOn([runs.chain], {
        chain: runs.chain,
        id: runs.id,
        state: runs.state,
        endedAt: runs.endedAt,
        createdAt: runs.createdAt,
      })
      .from(runs)
      .orderBy(runs.chain, desc(runs.createdAt), desc(runs.number)),
  )
  return newest
}

type Newest = ReturnType<typeof newestOf>

// The first run of a thread. It holds the title, the agent and the trigger.
const root = alias(runs, "root")

// A run of the thread that offers a handoff, and a run that took it.
const offer = alias(runs, "offer")
const taker = alias(runs, "taker")

// A literal, not a parameter: the status groups and the facets group by
// this expression, and Postgres does not match two parameters of one value
// as one expression (error 42803).
const offerDays = sql.raw(String(Math.trunc(HANDOFF_OFFER_DAYS)))

/**
 * The run has an open handoff offer: it passed with an offer that no run
 * took, the owner did not dismiss it, and it is not old (findings spec
 * 5.9). The same rule as `listOfferRuns`.
 */
function openOfferWhere(run: typeof runs | typeof offer): SQL<boolean> {
  return sql<boolean>`(${run.state} = 'succeeded'
      AND ${run.handoffTask} IS NOT NULL
      AND ${run.handoffDismissedAt} IS NULL
      AND ${run.endedAt} >= now() - make_interval(days => ${offerDays})
      AND NOT EXISTS (
        SELECT 1 FROM ${runs} AS ${taker} WHERE ${taker.handoffFrom} = ${run.id}
      ))`
}

// A refused host of a run of the thread, and a refusal of the same host
// before it.
const refused = alias(blockedAttempts, "refused")
const earlier = alias(blockedAttempts, "earlier")
const refusedRun = alias(runs, "refused_run")
const refusedView = alias(threadViews, "refused_view")

/**
 * The refusal is the first of its host: the egress proxy or the address
 * guard refused the host, and no other run was refused it before. A second
 * refusal of a known host is no news, so it makes no need. Equal times
 * order by the run id, so two runs at one instant give one need.
 */
function newHostWhere(attempt: typeof refused): SQL<boolean> {
  return sql<boolean>`(${attempt.kind} = 'network_refused'
      AND NOT EXISTS (
        SELECT 1 FROM ${blockedAttempts} AS ${earlier}
        WHERE ${earlier.kind} = 'network_refused'
          AND ${earlier.subject} = ${attempt.subject}
          AND (${earlier.createdAt}, ${earlier.runId}) < (${attempt.createdAt}, ${attempt.runId})
          AND ${earlier.runId} <> ${attempt.runId}
      ))`
}

/**
 * How a read evaluates the needs of its threads. `list`: it reads the need
 * of most threads (the sidebar, the counts, a filter), so Postgres may
 * build the set of threads with a need once and look each thread up in
 * it. `page`: it reads the need of a few known threads, so each thread
 * runs its own subquery through the indexes. Both give the same need.
 */
type NeedReach = "list" | "page"

/**
 * A new host of the thread that the owner has not seen: a run of the thread
 * was refused a new host after the owner last opened the thread. Opening
 * the thread clears it, as it clears a failure. For a `list` the subquery
 * reads the view of the thread itself and ties to the outer row by the
 * chain only, so Postgres can hash it once. For a `page` it reads the view
 * of the outer row, which keeps Postgres from building the set of every
 * thread for a few rows.
 */
function hasNewHostOf(newest: Newest, reach: NeedReach): SQL<boolean> {
  if (reach === "page") {
    return sql<boolean>`EXISTS (
      SELECT 1 FROM ${blockedAttempts} AS ${refused}
      JOIN ${runs} AS ${refusedRun} ON ${refusedRun.id} = ${refused.runId}
      WHERE ${refusedRun.chain} = ${newest.chain}
        AND (${threadViews.seenAt} IS NULL OR ${threadViews.seenAt} < ${refused.createdAt})
        AND ${newHostWhere(refused)}
    )`
  }
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${blockedAttempts} AS ${refused}
    JOIN ${runs} AS ${refusedRun} ON ${refusedRun.id} = ${refused.runId}
    LEFT JOIN ${threadViews} AS ${refusedView} ON ${refusedView.chain} = ${refusedRun.chain}
    WHERE ${refusedRun.chain} = ${newest.chain}
      AND (${refusedView.seenAt} IS NULL OR ${refusedView.seenAt} < ${refused.createdAt})
      AND ${newHostWhere(refused)}
  )`
}

/** A run of the thread has an open handoff offer. */
function hasOpenOfferOf(newest: Newest): SQL<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${runs} AS ${offer}
    WHERE ${offer.chain} = ${newest.chain} AND ${openOfferWhere(offer)}
  )`
}

/**
 * Why the thread needs the owner, or null (`ThreadNeedKind`). Every read
 * of "needs you" goes through this one rule, so the rows, the word of each
 * row and the counts agree.
 */
function needKindOf(
  newest: Newest,
  reach: NeedReach = "list",
): SQL<ThreadNeedKind | null> {
  return sql<ThreadNeedKind | null>`(CASE
    WHEN ${newest.state} = 'waiting' THEN 'answer'
    WHEN ${newest.state} = 'failed' AND (${threadViews.seenAt} IS NULL OR ${threadViews.seenAt} < ${newest.endedAt}) THEN 'failed'
    WHEN ${hasNewHostOf(newest, reach)} THEN 'host'
    WHEN ${hasOpenOfferOf(newest)} THEN 'offer'
  END)`
}

/**
 * The section of the thread (needs-you sidebar, spec 4.2), as one rule:
 * Working when the newest run runs or is queued, else Snoozed while the
 * snooze has not ended, else Needs you when the thread has a need, else
 * Settled. The sidebar rows, their totals and the settled pages all read
 * this one expression, so no read can put a thread in two sections or in
 * none. A query that uses it joins `threads` and `thread_views` on the
 * chain (`sectionJoins`).
 */
export function sectionOf(
  newest: Newest,
  reach: NeedReach = "list",
): SQL<ThreadSection> {
  return sql<ThreadSection>`(CASE
    WHEN ${newest.state} IN ('running', 'queued') THEN 'working'
    WHEN ${threads.snoozedUntil} > now() THEN 'snoozed'
    WHEN ${needKindOf(newest, reach)} IS NOT NULL THEN 'needs-you'
    ELSE 'settled'
  END)`
}

/**
 * The thread needs the owner: it is in the Needs you section. The threads
 * page, its count and each row read this, so they agree with the sidebar
 * about a snoozed or a working thread.
 */
function needsYouOf(newest: Newest): SQL<boolean> {
  return sql<boolean>`(${sectionOf(newest)} = 'needs-you')`
}

function hasPullRequestOf(newest: Newest): SQL<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM ${workspaces} JOIN ${runs} ON ${runs.id} = ${workspaces.runId}
    WHERE ${runs.chain} = ${newest.chain}
      AND ${workspaces.pullRequest} IS NOT NULL
      AND ${workspaces.repository} IS NOT NULL
  )`
}

// Threads of one millisecond are told apart by chain, so a page never cuts
// between two of them and loses one.
function stampOf(newest: Newest): SQL {
  return sql`date_trunc('milliseconds', ${newest.createdAt})`
}

function statusOf(newest: Newest): SQL<ThreadStatus> {
  // A status is of the newest run, so a snoozed question still groups under
  // "needs-you": "waiting" is no status of a thread.
  return sql<ThreadStatus>`(CASE WHEN ${needKindOf(newest)} IS NOT NULL THEN 'needs-you' ELSE ${newest.state} END)`
}

/** The place of a status group: its index in `threadStatuses`. */
function statusRankOf(newest: Newest): SQL<number> {
  const cases = threadStatuses.map(
    (status, index) => sql`WHEN ${status} THEN ${index}`,
  )
  return sql<number>`(CASE ${statusOf(newest)} ${sql.join(cases, sql` `)} END)`
}

export function statusRank(status: string): number {
  const index = threadStatuses.findIndex((value) => value === status)
  return index === -1 ? threadStatuses.length : index
}

// The agent groups sort by byte, so the service sorts the missed entries
// the same way.
function agentKeyOf(): SQL<string> {
  return sql<string>`(${root.agentId} COLLATE "C")`
}

function groupOf(newest: Newest, query: ThreadQuery): SQL<string> {
  switch (query.groupBy ?? "none") {
    case "status":
      return statusOf(newest)
    case "agent":
      return sql<string>`${root.agentId}`
    case "day":
      return sql<string>`to_char(${newest.createdAt} AT TIME ZONE ${query.timeZone ?? "UTC"}, 'YYYY-MM-DD')`
    case "none":
      return sql<string>`'all'`
  }
}

/**
 * The part of the sort that puts the groups in order. The day groups follow
 * the time, and with no groups there is nothing to sort.
 */
function rankOf(newest: Newest, groupBy: ThreadGroupBy): SQL | null {
  if (groupBy === "status") return statusRankOf(newest)
  if (groupBy === "agent") return agentKeyOf()
  return null
}

function fieldWhere<T extends string>(
  column: SQL,
  filter: FieldFilter<T> | undefined,
): SQL | undefined {
  if (filter === undefined) return undefined
  if (filter.values.length === 0) return filter.not ? undefined : sql`false`
  return filter.not
    ? notInArray(column, [...filter.values])
    : inArray(column, [...filter.values])
}

function filtersWhere(
  newest: Newest,
  filters: ThreadFilters = {},
): SQL | undefined {
  return and(
    fieldWhere(statusOf(newest), filters.status),
    fieldWhere(sql`${root.agentId}`, filters.agent),
    fieldWhere(sql`${root.triggerKind}`, filters.trigger),
  )
}

function sectionsWhere(
  newest: Newest,
  sections: readonly ThreadSection[] | undefined,
): SQL | undefined {
  if (sections === undefined) return undefined
  if (sections.length === 0) return sql`false`
  return inArray(sectionOf(newest), [...sections])
}

function viewWhere(newest: Newest, view: ThreadView = "all"): SQL | undefined {
  switch (view) {
    case "all":
      return undefined
    case "needs-you":
      return needsYouOf(newest)
    case "failed":
      return eq(newest.state, "failed")
    case "pull-request":
      return hasPullRequestOf(newest)
  }
}

/** The threads after the cursor, in the order of the feed. */
function afterWhere(
  newest: Newest,
  query: ThreadQuery,
  before: ThreadCursor,
): SQL {
  const time =
    (query.order ?? "newest") === "newest"
      ? sql`(${stampOf(newest)}, ${newest.chain}) < (${new Date(before.ms).toISOString()}::timestamptz, ${before.chain}::uuid)`
      : sql`(${stampOf(newest)}, ${newest.chain}) > (${new Date(before.ms).toISOString()}::timestamptz, ${before.chain}::uuid)`
  const groupBy = query.groupBy ?? "none"
  const rank = rankOf(newest, groupBy)
  if (rank === null) return time
  const last =
    groupBy === "status"
      ? sql`${statusRank(before.group)}`
      : sql`(${before.group} COLLATE "C")`
  return sql`(${rank} > ${last} OR (${rank} = ${last} AND ${time}))`
}

/**
 * The threads of the feed, from their chains and their newest runs. The
 * rows hold no need and no section: `needsAndSectionsOf` reads them for
 * the rows of the page only.
 */
function threadsQuery(
  orm: Orm,
  query: ThreadQuery,
  where: (newest: Newest) => SQL | undefined,
) {
  const newest = newestOf(orm)
  return {
    newest,
    query: orm
      .with(newest)
      .select({
        chain: newest.chain,
        newest: newest.id,
        title: threadTitleOf(root),
        group: groupOf(newest, query),
        snoozedUntil: threads.snoozedUntil,
        newestEndedAt: newest.endedAt,
        agentId: root.agentId,
        trigger: root.triggerKind,
        ms: sql<number>`(extract(epoch FROM ${stampOf(newest)}) * 1000)::bigint`.mapWith(
          Number,
        ),
      })
      .from(newest)
      .innerJoin(root, eq(root.id, newest.chain))
      .leftJoin(threadViews, eq(threadViews.chain, newest.chain))
      .leftJoin(threads, eq(threads.chain, newest.chain))
      .where(where(newest)),
  }
}

/**
 * The need and the section of each thread of a page. A page selects its
 * rows first and reads these after, for its rows only: Postgres plans the
 * subqueries of a need for every thread that the page sorts, so a page of
 * 50 rows built the set of new hosts of all threads, twice.
 */
async function needsAndSectionsOf(
  db: Db,
  chains: readonly string[],
): Promise<
  Map<string, { need: ThreadNeedKind | null; section: ThreadSection }>
> {
  if (chains.length === 0) return new Map()
  const newest = newestOf(db.orm)
  const rows = await run(
    db.orm
      .with(newest)
      .select({
        chain: newest.chain,
        need: needKindOf(newest, "page"),
        section: sectionOf(newest, "page"),
      })
      .from(newest)
      .leftJoin(threadViews, eq(threadViews.chain, newest.chain))
      .leftJoin(threads, eq(threads.chain, newest.chain))
      .where(inArray(newest.chain, [...chains])),
  )
  return new Map(rows.map((row) => [row.chain, row]))
}

type PageRow = {
  chain: string
  newest: string
  title: string
  group: string
  need: ThreadNeedKind | null
  section: ThreadSection
  snoozedUntil: Date | null
  newestEndedAt: Date | null
  agentId: string
  trigger: string
  ms: number
}

/** The run count, the cost, the time and the pull request of each thread. */
async function withSums(db: Db, rows: readonly PageRow[], words: boolean) {
  const chains = rows.map((row) => row.chain)
  if (chains.length === 0) return []
  const sums = await run(
    db.orm
      .select({
        chain: runs.chain,
        runs: count(),
        costUsd: sum(runs.costUsd).mapWith(Number),
        endedMs:
          sql<number>`coalesce(sum(extract(epoch FROM ${runs.endedAt} - ${runs.startedAt}) * 1000) FILTER (WHERE ${runs.startedAt} IS NOT NULL AND ${runs.endedAt} IS NOT NULL), 0)::float8`.mapWith(
            Number,
          ),
      })
      .from(runs)
      .where(inArray(runs.chain, chains))
      .groupBy(runs.chain),
  )
  // A follow-up and a retry copy the pull request, so the newest run that
  // names one names the newest.
  const pulls = await run(
    db.orm
      .selectDistinctOn([runs.chain], {
        chain: runs.chain,
        repository: workspaces.repository,
        number: workspaces.pullRequest,
        branch: workspaces.branch,
      })
      .from(workspaces)
      .innerJoin(runs, eq(runs.id, workspaces.runId))
      .where(
        and(
          inArray(runs.chain, chains),
          sql`${workspaces.pullRequest} IS NOT NULL`,
          sql`${workspaces.repository} IS NOT NULL`,
        ),
      )
      .orderBy(runs.chain, desc(runs.createdAt), desc(runs.number)),
  )
  const sumOf = new Map(sums.map((row) => [row.chain, row]))
  const pullOf = new Map(pulls.map((row) => [row.chain, row]))
  const needOf = await needsOf(db, rows, words)
  const whereOf = await wheresOf(db, chains)
  return rows.map((row): ThreadRow => {
    const found = sumOf.get(row.chain)
    const pull = pullOf.get(row.chain)
    const pullRequest =
      pull === undefined || pull.repository === null || pull.number === null
        ? null
        : {
            repository: pull.repository,
            number: pull.number,
            branch: pull.branch,
          }
    return {
      chain: row.chain,
      group: row.group,
      ms: row.ms,
      title: row.title,
      newest: row.newest,
      runs: found?.runs ?? 1,
      costUsd: found?.costUsd ?? 0,
      endedMs: Math.round(found?.endedMs ?? 0),
      needsYou: row.section === "needs-you",
      need: needOf.get(row.chain) ?? null,
      section: row.section,
      snoozedUntil: row.section === "snoozed" ? row.snoozedUntil : null,
      where: whereOfThread(row, pullRequest, whereOf.get(row.chain)),
      pullRequest,
    }
  })
}

/**
 * The need of each row that has one: when it began and, for an offer, the
 * run that offers it. A wait begins at its first open question.
 */
async function needsOf(
  db: Db,
  rows: readonly PageRow[],
  words: boolean,
): Promise<Map<string, ThreadNeed>> {
  const waiting = rows.flatMap((row) =>
    row.need === "answer" ? [row.newest] : [],
  )
  const offering = rows.flatMap((row) =>
    row.need === "offer" ? [row.chain] : [],
  )
  const refusing = rows.flatMap((row) =>
    row.need === "host" ? [row.chain] : [],
  )
  // The first open question of each waiting run.
  const asks =
    waiting.length === 0
      ? []
      : await run(
          db.orm
            .selectDistinctOn([approvals.runId], {
              runId: approvals.runId,
              since: approvals.createdAt,
              question: approvals.question,
            })
            .from(approvals)
            .where(
              and(
                inArray(approvals.runId, waiting),
                eq(approvals.state, "pending"),
              ),
            )
            .orderBy(approvals.runId, asc(approvals.createdAt)),
        )
  // The newest open offer of each thread.
  const offers =
    offering.length === 0
      ? []
      : await run(
          db.orm
            .selectDistinctOn([runs.chain], {
              chain: runs.chain,
              runId: runs.id,
              agentId: runs.agentId,
              endedAt: runs.endedAt,
            })
            .from(runs)
            .where(and(inArray(runs.chain, offering), openOfferWhere(runs)))
            .orderBy(runs.chain, desc(runs.endedAt), desc(runs.number)),
        )
  // The newest new host of each thread that the owner has not seen.
  const hosts =
    refusing.length === 0
      ? []
      : await run(
          db.orm
            .selectDistinctOn([refusedRun.chain], {
              chain: refusedRun.chain,
              runId: refused.runId,
              name: refused.subject,
              detail: refused.detail,
              since: refused.createdAt,
            })
            .from(refused)
            .innerJoin(refusedRun, eq(refusedRun.id, refused.runId))
            .leftJoin(threadViews, eq(threadViews.chain, refusedRun.chain))
            .where(
              and(
                inArray(refusedRun.chain, refusing),
                sql`(${threadViews.seenAt} IS NULL OR ${threadViews.seenAt} < ${refused.createdAt})`,
                newHostWhere(refused),
              ),
            )
            .orderBy(refusedRun.chain, desc(refused.createdAt)),
        )
  const hostOf = new Map(hosts.map((row) => [row.chain, row]))
  const askOf = new Map(asks.map((row) => [row.runId, row]))
  const offerOf = new Map(offers.map((row) => [row.chain, row]))
  const said = words
    ? await lastWordsOf(db, [
        ...rows.flatMap((row) => (row.need === "failed" ? [row.newest] : [])),
        ...offers.map((row) => row.runId),
      ])
    : new Map<string, string>()
  const needs = new Map<string, ThreadNeed>()
  for (const row of rows) {
    const placed = new Date(row.ms)
    switch (row.need) {
      case null:
        break
      case "answer":
        needs.set(row.chain, {
          kind: "answer",
          since: askOf.get(row.newest)?.since ?? placed,
          offer: null,
          host: null,
          words: words ? (askOf.get(row.newest)?.question ?? null) : null,
        })
        break
      case "failed":
        needs.set(row.chain, {
          kind: "failed",
          since: row.newestEndedAt ?? placed,
          offer: null,
          host: null,
          words: said.get(row.newest) ?? null,
        })
        break
      case "host": {
        const found = hostOf.get(row.chain)
        needs.set(row.chain, {
          kind: "host",
          since: found?.since ?? placed,
          offer: null,
          host:
            found === undefined
              ? null
              : { runId: found.runId, name: found.name },
          words:
            words && found !== undefined
              ? `The sandbox refused ${found.name}${found.detail === null ? "" : ` (${found.detail})`}. No earlier run asked for this host.`
              : null,
        })
        break
      }
      case "offer": {
        const found = offerOf.get(row.chain)
        needs.set(row.chain, {
          kind: "offer",
          since: found?.endedAt ?? placed,
          offer:
            found === undefined
              ? null
              : { runId: found.runId, agentId: found.agentId },
          host: null,
          words: found === undefined ? null : (said.get(found.runId) ?? null),
        })
        break
      }
    }
  }
  return needs
}

/**
 * The last words of each run: the text of its last step of the main model,
 * else the message of its failure, else the sentence of its result. The
 * text of a subagent is not what the agent said to the owner.
 */
async function lastWordsOf(
  db: Db,
  runIds: readonly string[],
): Promise<Map<string, string>> {
  if (runIds.length === 0) return new Map()
  const texts = await run(
    db.orm
      .selectDistinctOn([runEvents.runId], {
        runId: runEvents.runId,
        text: sql<string | null>`${runEvents.event}->>'text'`,
      })
      .from(runEvents)
      .innerJoin(
        runSteps,
        and(
          eq(runSteps.runId, runEvents.runId),
          eq(runSteps.step, sql`(${runEvents.event}->>'step')::int`),
        ),
      )
      .where(
        and(
          inArray(runEvents.runId, [...runIds]),
          eq(runEvents.type, "step.end"),
          sql`${runEvents.event}->>'kind' = 'text'`,
          sql`btrim(${runEvents.event}->>'text') <> ''`,
          sql`${runSteps.parentToolUseId} IS NULL`,
        ),
      )
      .orderBy(runEvents.runId, desc(runEvents.seq)),
  )
  // A run with no text step, such as one that ends in a structured result,
  // falls back to its failure, else to the sentence of its result.
  const ends = await run(
    db.orm
      .select({
        runId: runs.id,
        failure: runs.failureMessage,
        result: runs.resultSentence,
      })
      .from(runs)
      .where(inArray(runs.id, [...runIds])),
  )
  const words = new Map<string, string>()
  for (const row of ends) {
    const end = row.failure ?? row.result
    if (end !== null && end.trim() !== "") words.set(row.runId, end.trim())
  }
  for (const row of texts) {
    if (row.text !== null) words.set(row.runId, row.text.trim())
  }
  return words
}

type FoundWhere = {
  workspace?: { repository: string; branch: string }
  run?: {
    repository: string
    branch: string | null
    pullRequest: number | null
  }
}

/**
 * The newest repository that each thread names: of a workspace, and of a
 * run (its webhook subject, the repository it asked for, or the one of its
 * handoff offer).
 */
async function wheresOf(
  db: Db,
  chains: readonly string[],
): Promise<Map<string, FoundWhere>> {
  const spaces = await run(
    db.orm
      .selectDistinctOn([runs.chain], {
        chain: runs.chain,
        repository: workspaces.repository,
        branch: workspaces.branch,
      })
      .from(workspaces)
      .innerJoin(runs, eq(runs.id, workspaces.runId))
      .where(
        and(
          inArray(runs.chain, [...chains]),
          sql`${workspaces.repository} IS NOT NULL`,
        ),
      )
      .orderBy(runs.chain, desc(runs.createdAt), desc(runs.number)),
  )
  const named = await run(
    db.orm
      .selectDistinctOn([runs.chain], {
        chain: runs.chain,
        subjectRepository: runs.subjectRepository,
        subjectBranch: runs.subjectBranch,
        subjectPullRequest: runs.subjectPullRequest,
        repository: runs.repository,
        handoffRepository: runs.handoffRepository,
      })
      .from(runs)
      .where(
        and(
          inArray(runs.chain, [...chains]),
          sql`coalesce(${runs.subjectRepository}, ${runs.repository}, ${runs.handoffRepository}) IS NOT NULL`,
        ),
      )
      .orderBy(runs.chain, desc(runs.createdAt), desc(runs.number)),
  )
  const found = new Map<string, FoundWhere>()
  for (const row of spaces) {
    if (row.repository === null) continue
    found.set(row.chain, {
      workspace: { repository: row.repository, branch: row.branch },
    })
  }
  for (const row of named) {
    const subject =
      row.subjectRepository === null
        ? null
        : {
            repository: row.subjectRepository,
            branch: row.subjectBranch,
            pullRequest: row.subjectPullRequest,
          }
    const repository = row.repository ?? row.handoffRepository
    const value =
      subject ??
      (repository === null
        ? null
        : { repository, branch: null, pullRequest: null })
    if (value === null) continue
    found.set(row.chain, { ...found.get(row.chain), run: value })
  }
  return found
}

/**
 * Where the thread works. A pull request names its branch too, so it wins,
 * and a pull request that a webhook select named comes next. A workspace
 * comes next, as it holds the branch of the work. A run that names a
 * repository with no workspace comes last.
 */
function whereOfThread(
  row: PageRow,
  pull: ThreadRow["pullRequest"],
  found: FoundWhere | undefined,
): ThreadWhere {
  if (pull !== null) {
    return {
      kind: "repository",
      repository: pull.repository,
      branch: pull.branch,
      pullRequest: pull.number,
    }
  }
  // A pull request that a webhook select named wins over the workspace: the
  // branch of the workspace is the work branch, not the one of that PR.
  if (found?.run !== undefined && found.run.pullRequest !== null) {
    return { kind: "repository", ...found.run }
  }
  if (found?.workspace !== undefined) {
    return {
      kind: "repository",
      repository: found.workspace.repository,
      branch: found.workspace.branch,
      pullRequest: null,
    }
  }
  if (found?.run !== undefined) return { kind: "repository", ...found.run }
  return {
    kind: "agent",
    agentId: row.agentId,
    trigger: row.trigger as TriggerKind,
  }
}

function checkLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > maxPageSize) {
    throw new Error(`The limit must be from 1 to ${maxPageSize}. Got ${limit}.`)
  }
}

/**
 * The threads of the view and the filters, by group, then by the creation
 * of the newest run. `before` is the cursor of the last thread of the page
 * before. `nextCursor` is null on the last page.
 */
export async function listThreads(
  db: Db,
  options: ThreadQuery & { limit?: number; before?: ThreadCursor } = {},
): Promise<{ threads: ThreadRow[]; nextCursor: ThreadCursor | null }> {
  const limit = options.limit ?? defaultPageSize
  checkLimit(limit)
  const { before } = options
  const { newest, query } = threadsQuery(db.orm, options, (newest) =>
    and(
      viewWhere(newest, options.view),
      sectionsWhere(newest, options.sections),
      filtersWhere(newest, options.filters),
      before === undefined ? undefined : afterWhere(newest, options, before),
    ),
  )
  const rank = rankOf(newest, options.groupBy ?? "none")
  const way = (options.order ?? "newest") === "newest" ? desc : asc
  // The same sort as the cursor: the group, the stamp, then the chain.
  const rows = await run(
    query
      .orderBy(
        ...(rank === null ? [] : [asc(rank)]),
        way(stampOf(newest)),
        way(newest.chain),
      )
      .limit(limit + 1),
  )
  const sliced = rows.slice(0, limit)
  const placed = await needsAndSectionsOf(
    db,
    sliced.map((row) => row.chain),
  )
  const page = sliced.map((row): PageRow => {
    const found = placed.get(row.chain)
    return {
      ...row,
      need: found?.need ?? null,
      section: found?.section ?? "settled",
    }
  })
  const last = page.at(-1)
  return {
    threads: await withSums(db, page, options.words ?? false),
    nextCursor:
      rows.length > limit && last
        ? { group: last.group, ms: last.ms, chain: last.chain }
        : null,
  }
}

/**
 * Each group of the view and the filters, in the order of the feed, with
 * its threads, their cost and the median time of the threads that ended.
 */
export async function groupThreads(
  db: Db,
  query: ThreadQuery,
): Promise<ThreadGroupStats[]> {
  const newest = newestOf(db.orm)
  const sums = db.orm.$with("sums").as(
    db.orm
      .select({
        chain: runs.chain,
        costUsd: sql<number>`coalesce(sum(${runs.costUsd}), 0)::float8`.as(
          "thread_cost_usd",
        ),
        endedMs:
          sql<number>`coalesce(sum(extract(epoch FROM ${runs.endedAt} - ${runs.startedAt}) * 1000) FILTER (WHERE ${runs.startedAt} IS NOT NULL AND ${runs.endedAt} IS NOT NULL), 0)::float8`.as(
            "thread_ended_ms",
          ),
      })
      .from(runs)
      .groupBy(runs.chain),
  )
  const group = groupOf(newest, query)
  const groupBy = query.groupBy ?? "none"
  const rows = await run(
    db.orm
      .with(newest, sums)
      .select({
        key: group,
        threads: count(),
        costUsd: sql<number>`coalesce(sum(${sums.costUsd}), 0)::float8`.mapWith(
          Number,
        ),
        medianMs: sql<
          number | null
        >`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${sums.endedMs}) FILTER (WHERE ${newest.state} IN ('succeeded', 'failed'))`.mapWith(
          (value: unknown) => (value === null ? null : Number(value)),
        ),
      })
      .from(newest)
      .innerJoin(root, eq(root.id, newest.chain))
      .innerJoin(sums, eq(sums.chain, newest.chain))
      .leftJoin(threadViews, eq(threadViews.chain, newest.chain))
      .leftJoin(threads, eq(threads.chain, newest.chain))
      .where(
        and(
          viewWhere(newest, query.view),
          sectionsWhere(newest, query.sections),
          filtersWhere(newest, query.filters),
        ),
      )
      // By position: the day key binds the zone as a parameter, and Postgres
      // does not match two parameters of one value as one expression.
      .groupBy(sql`1`),
  )
  return rows
    .map((row) => ({
      key: row.key,
      threads: row.threads,
      costUsd: row.costUsd,
      medianMs: row.medianMs === null ? null : Math.round(row.medianMs),
    }))
    .toSorted((a, b) => compareGroups(groupBy, query.order, a.key, b.key))
}

/** The order of two group keys in the feed, as the SQL sort gives it. */
export function compareGroups(
  groupBy: ThreadGroupBy,
  order: ThreadOrder = "newest",
  a: string,
  b: string,
): number {
  switch (groupBy) {
    case "status":
      return statusRank(a) - statusRank(b)
    case "agent":
      return byteCompare(a, b)
    case "day":
      return order === "newest" ? byteCompare(b, a) : byteCompare(a, b)
    case "none":
      return 0
  }
}

function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b))
}

/**
 * The threads of a view by status, agent and trigger, with no filter. The
 * filter menus count from them.
 */
export async function facetThreads(
  db: Db,
  view: ThreadView = "all",
): Promise<ThreadFacetRow[]> {
  const newest = newestOf(db.orm)
  const status = statusOf(newest)
  const rows = await run(
    db.orm
      .with(newest)
      .select({
        status,
        agentId: root.agentId,
        trigger: root.triggerKind,
        threads: count(),
      })
      .from(newest)
      .innerJoin(root, eq(root.id, newest.chain))
      .leftJoin(threadViews, eq(threadViews.chain, newest.chain))
      .leftJoin(threads, eq(threads.chain, newest.chain))
      .where(viewWhere(newest, view))
      .groupBy(status, root.agentId, root.triggerKind),
  )
  return rows.map((row) => ({
    status: row.status,
    agentId: row.agentId,
    trigger: row.trigger as TriggerKind,
    threads: row.threads,
  }))
}

/** The sections of the sidebar, as one read gives them. */
export type SidebarThreads = {
  /** Every thread that needs the owner, and up to 200 Working and 200 Snoozed threads, newest first. */
  open: ThreadRow[]
  /** The newest settled threads. */
  settled: ThreadRow[]
  /** The cursor after the last settled row. Null when none is left. */
  settledCursor: ThreadCursor | null
  totals: Record<ThreadSection, number>
}

// The rows of each section that the sidebar reads at once. Needs you is
// never cut: each thread there waits for the owner. Working and Snoozed
// show at most their cap, and the totals still count every thread.
// Settled shows its first 5 and pages the rest.
const sidebarLimits: Record<ThreadSection, number | null> = {
  "needs-you": null,
  working: 200,
  snoozed: 200,
  settled: 5,
}

/**
 * The sidebar (needs-you sidebar, spec 4.4): the open threads, the first
 * settled threads and the total of each section, all from `sectionOf`.
 * One statement reads them, so each thread is placed once, and the rows
 * and the totals come from the same snapshot.
 */
export async function sidebarThreads(
  db: Db,
  filters?: ThreadFilters,
): Promise<SidebarThreads> {
  const newest = newestOf(db.orm)
  const section = sectionOf(newest)
  const ms = sql`${stampOf(newest)}`
  const sectioned = db.orm
    .with(newest)
    .select({
      chain: sql<string>`${newest.chain}`.as("chain"),
      newest: sql<string>`${newest.id}`.as("newest"),
      title: sql<string>`${threadTitleOf(root)}`.as("title"),
      group: sql<string>`'all'`.as("group"),
      need: sql<ThreadNeedKind | null>`${needKindOf(newest)}`.as("need"),
      section: sql<ThreadSection>`${section}`.as("section"),
      snoozedUntil: sql<Date | string | null>`${threads.snoozedUntil}`.as(
        "snoozed_until",
      ),
      newestEndedAt: sql<Date | string | null>`${newest.endedAt}`.as(
        "newest_ended_at",
      ),
      agentId: sql<string>`${root.agentId}`.as("agent_id"),
      trigger: sql<string>`${root.triggerKind}`.as("trigger"),
      ms: sql<string>`(extract(epoch FROM ${ms}) * 1000)::bigint`.as("ms"),
      place:
        sql<number>`row_number() OVER (PARTITION BY ${section} ORDER BY ${ms} DESC, ${newest.chain} DESC)`.as(
          "place",
        ),
      total: sql<number>`count(*) OVER (PARTITION BY ${section})`.as("total"),
    })
    .from(newest)
    .innerJoin(root, eq(root.id, newest.chain))
    .leftJoin(threadViews, eq(threadViews.chain, newest.chain))
    .leftJoin(threads, eq(threads.chain, newest.chain))
    .where(filtersWhere(newest, filters))
    .as("sectioned")
  const capped = threadSections.map((name) => {
    const limit = sidebarLimits[name]
    return limit === null
      ? eq(sectioned.section, name)
      : and(eq(sectioned.section, name), lte(sectioned.place, limit))
  })
  const rows = await run(
    db.orm
      .select()
      .from(sectioned)
      .where(or(...capped))
      .orderBy(desc(sectioned.ms), desc(sectioned.chain)),
  )
  const totals: Record<ThreadSection, number> = {
    "needs-you": 0,
    working: 0,
    snoozed: 0,
    settled: 0,
  }
  const open: PageRow[] = []
  const settled: PageRow[] = []
  for (const row of rows) {
    totals[row.section] = Number(row.total)
    const page: PageRow = {
      chain: row.chain,
      newest: row.newest,
      title: row.title,
      group: row.group,
      need: row.need,
      section: row.section,
      snoozedUntil:
        row.snoozedUntil === null ? null : new Date(row.snoozedUntil),
      newestEndedAt:
        row.newestEndedAt === null ? null : new Date(row.newestEndedAt),
      agentId: row.agentId,
      trigger: row.trigger,
      ms: Number(row.ms),
    }
    if (row.section === "settled") settled.push(page)
    else open.push(page)
  }
  const last = settled.at(-1)
  const [openRows, settledRows] = await Promise.all([
    withSums(db, open, true),
    withSums(db, settled, true),
  ])
  return {
    open: openRows,
    settled: settledRows,
    settledCursor:
      last !== undefined && totals.settled > settled.length
        ? { group: last.group, ms: last.ms, chain: last.chain }
        : null,
    totals,
  }
}

/** True when a thread starts at this run: the chain of a first run. */
async function isThread(db: Db, chain: string): Promise<boolean> {
  const [found] = await run(
    db.orm
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.id, chain), eq(runs.chain, chain))),
  )
  return found !== undefined
}

/**
 * Snoozes the thread until this time. A new run of the thread ends the
 * snooze sooner (decision 5, in `createRun`). False when no thread has
 * this chain.
 */
export async function snoozeThread(
  db: Db,
  chain: string,
  until: Date,
): Promise<boolean> {
  if (!(await isThread(db, chain))) return false
  await run(
    db.orm
      .insert(threads)
      .values({ chain, snoozedUntil: until })
      .onConflictDoUpdate({
        target: threads.chain,
        set: { snoozedUntil: until },
      }),
  )
  return true
}

/** Ends the snooze of the thread now. False when no thread has this chain. */
export async function wakeThread(db: Db, chain: string): Promise<boolean> {
  if (!(await isThread(db, chain))) return false
  await run(
    db.orm
      .update(threads)
      .set({ snoozedUntil: null })
      .where(eq(threads.chain, chain)),
  )
  return true
}

/**
 * What a settle did. `answer`: the newest run waits for the owner, and only
 * an answer moves it. `missing`: no thread has this chain.
 */
export type SettleResult = "settled" | "answer" | "missing"

/**
 * Moves a thread that needs the owner to Settled, with the write that fits
 * its need (decision 1): a failure or a new host is seen, and each open offer of the
 * thread is dismissed. No settled flag exists. A thread that waits for an
 * answer does not settle.
 */
export async function settleThread(
  db: Db,
  chain: string,
  at: Date = new Date(),
): Promise<SettleResult> {
  const [newest] = await run(
    db.orm
      .select({ state: runs.state })
      .from(runs)
      .where(eq(runs.chain, chain))
      .orderBy(desc(runs.createdAt), desc(runs.number))
      .limit(1),
  )
  if (newest === undefined || !(await isThread(db, chain))) return "missing"
  if (newest.state === "waiting") return "answer"
  // Seen clears a failure and a new host. With neither it changes nothing.
  await markThreadSeen(db, chain, at)
  await run(
    db.orm
      .update(runs)
      .set({
        handoffDismissedAt: sql`coalesce(${runs.handoffDismissedAt}, ${at.toISOString()}::timestamptz)`,
      })
      .where(and(eq(runs.chain, chain), openOfferWhere(runs))),
  )
  // A settled thread waits for nothing, so a snooze would only keep it out
  // of Settled.
  await run(
    db.orm
      .update(threads)
      .set({ snoozedUntil: null })
      .where(eq(threads.chain, chain)),
  )
  return "settled"
}

/**
 * Notes that the owner opened the thread now, so its failure and its new
 * host leave "Needs you". False when no thread has this chain.
 */
export async function markThreadSeen(
  db: Db,
  chain: string,
  at: Date = new Date(),
): Promise<boolean> {
  const [found] = await run(
    db.orm
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.id, chain), eq(runs.chain, chain))),
  )
  if (found === undefined) return false
  await run(
    db.orm
      .insert(threadViews)
      .values({ chain, seenAt: at })
      .onConflictDoUpdate({
        target: threadViews.chain,
        set: {
          seenAt: sql`GREATEST(${threadViews.seenAt}, excluded.seen_at)`,
        },
      }),
  )
  return true
}

/**
 * The thread of a run for the live stream: its title, and the number of runs
 * of the thread up to this one.
 */
export async function threadOfRun(
  db: Db,
  runId: string,
): Promise<{ chain: string; title: string; runs: number } | null> {
  const self = alias(runs, "self")
  const [row] = await run(
    db.orm
      .select({
        chain: self.chain,
        title: threadTitleOf(root),
        runs: sql<number>`(
          SELECT count(*) FROM ${runs}
          WHERE ${runs.chain} = ${self.chain}
            AND (${runs.createdAt}, ${runs.number}) <= (${self.createdAt}, ${self.number})
        )`.mapWith(Number),
      })
      .from(self)
      .innerJoin(root, eq(root.id, self.chain))
      .leftJoin(threads, eq(threads.chain, self.chain))
      .where(eq(self.id, runId)),
  )
  return row ?? null
}
