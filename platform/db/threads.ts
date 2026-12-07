// The queries of the thread feed. A thread is a first run and its follow-ups:
// the runs that share `runs.chain`. The Runs screen lists threads, newest
// activity first, and pages them by thread, so one thread never splits
// across two pages. The state of a thread is the state of its newest run.

import { and, count, desc, eq, inArray, sql, sum, type SQL } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"

import { isRunState, type RunState } from "../runs/lifecycle"
import { run, type Db, type Orm } from "./pool"
import { runs, threadViews, workspaces } from "./schema"

import type { TriggerKind } from "./runs"

/** What cuts the feed: the agent and the trigger of the first run. */
export type ThreadCut = { agentId?: string; trigger?: TriggerKind }

/**
 * A filter by the newest run. `needs-you`: it waits for the owner, or it
 * failed after the owner last opened the thread. `pull-request`: a run of
 * the thread opened a pull request.
 */
export type ThreadFilter = "all" | "needs-you" | "pull-request" | RunState

/** The cursor of the feed: the time of the newest run and the chain. */
export type ThreadCursor = { ms: number; chain: string }

export type ThreadRow = {
  /** The id of the first run, which names the thread. */
  chain: string
  /** The title of the first run. */
  title: string
  /** The id of the newest run. */
  newest: string
  runs: number
  costUsd: number
  /** The time of each run that ended, from its start to its end. */
  endedMs: number
  needsYou: boolean
  /** The newest pull request that a run of the thread opened. */
  pullRequest: { repository: string; number: number; branch: string } | null
}

export type ThreadCounts = {
  /** The threads, by the state of the newest run. */
  states: Record<RunState, number>
  threads: number
  needsYou: number
  pullRequest: number
  /** The runs and their cost, over all threads of the cut. */
  runs: number
  costUsd: number
}

const defaultPageSize = 50
const maxPageSize = 200
/** Enough for each thread that runs or needs the owner at one time. */
const maxPinned = 100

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

function needsYouOf(newest: Newest): SQL<boolean> {
  return sql<boolean>`(${newest.state} = 'waiting' OR (${newest.state} = 'failed' AND (${threadViews.seenAt} IS NULL OR ${threadViews.seenAt} < ${newest.endedAt})))`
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

function cutWhere(cut: ThreadCut): SQL | undefined {
  return and(
    cut.agentId === undefined ? undefined : eq(root.agentId, cut.agentId),
    cut.trigger === undefined ? undefined : eq(root.triggerKind, cut.trigger),
  )
}

function filterWhere(newest: Newest, filter: ThreadFilter): SQL | undefined {
  if (filter === "all") return undefined
  if (filter === "needs-you") return needsYouOf(newest)
  if (filter === "pull-request") return hasPullRequestOf(newest)
  return eq(newest.state, filter)
}

/** The threads of the feed, from their chains and their newest runs. */
function threadsQuery(orm: Orm, where: (newest: Newest) => SQL | undefined) {
  const newest = newestOf(orm)
  return {
    newest,
    query: orm
      .with(newest)
      .select({
        chain: newest.chain,
        newest: newest.id,
        title: root.title,
        needsYou: needsYouOf(newest).mapWith(Boolean),
        ms: sql<number>`(extract(epoch FROM ${stampOf(newest)}) * 1000)::bigint`.mapWith(
          Number,
        ),
      })
      .from(newest)
      .innerJoin(root, eq(root.id, newest.chain))
      .leftJoin(threadViews, eq(threadViews.chain, newest.chain))
      .where(where(newest)),
  }
}

type PageRow = {
  chain: string
  newest: string
  title: string
  needsYou: boolean
  ms: number
}

/** The run count, the cost, the time and the pull request of each thread. */
async function withSums(db: Db, rows: readonly PageRow[]) {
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
  return rows.map((row): ThreadRow => {
    const found = sumOf.get(row.chain)
    const pull = pullOf.get(row.chain)
    return {
      chain: row.chain,
      title: row.title,
      newest: row.newest,
      runs: found?.runs ?? 1,
      costUsd: found?.costUsd ?? 0,
      endedMs: Math.round(found?.endedMs ?? 0),
      needsYou: row.needsYou,
      pullRequest:
        pull === undefined || pull.repository === null || pull.number === null
          ? null
          : {
              repository: pull.repository,
              number: pull.number,
              branch: pull.branch,
            },
    }
  })
}

function checkLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > maxPageSize) {
    throw new Error(`The limit must be from 1 to ${maxPageSize}. Got ${limit}.`)
  }
}

/**
 * The threads of the cut and the filter, newest activity first: by the
 * creation of the newest run. `before` is the cursor of the last thread of
 * the page before. `nextCursor` is null on the last page.
 */
export async function listThreads(
  db: Db,
  options: ThreadCut & {
    filter?: ThreadFilter
    limit?: number
    before?: ThreadCursor
  } = {},
): Promise<{ threads: ThreadRow[]; nextCursor: ThreadCursor | null }> {
  const limit = options.limit ?? defaultPageSize
  checkLimit(limit)
  const { before } = options
  const { newest, query } = threadsQuery(db.orm, (newest) =>
    and(
      cutWhere(options),
      filterWhere(newest, options.filter ?? "all"),
      before === undefined
        ? undefined
        : sql`(${stampOf(newest)}, ${newest.chain}) < (${new Date(before.ms).toISOString()}::timestamptz, ${before.chain}::uuid)`,
    ),
  )
  // The same sort as the cursor: the stamp, then the chain.
  const rows = await run(
    query.orderBy(desc(stampOf(newest)), desc(newest.chain)).limit(limit + 1),
  )
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    threads: await withSums(db, page),
    nextCursor:
      rows.length > limit && last ? { ms: last.ms, chain: last.chain } : null,
  }
}

/**
 * The threads that go above the days of the feed: each one that needs the
 * owner, then each one whose newest run runs. Newest activity first in each.
 */
export async function listPinnedThreads(
  db: Db,
  cut: ThreadCut = {},
): Promise<ThreadRow[]> {
  const { newest, query } = threadsQuery(db.orm, (newest) =>
    and(
      cutWhere(cut),
      sql`(${needsYouOf(newest)} OR ${newest.state} = 'running')`,
    ),
  )
  const rows = await run(
    query.orderBy(desc(stampOf(newest)), desc(newest.chain)).limit(maxPinned),
  )
  const threads = await withSums(db, rows)
  return [
    ...threads.filter((thread) => thread.needsYou),
    ...threads.filter((thread) => !thread.needsYou),
  ]
}

/** The counts of the chips, over all threads of the cut. */
export async function countThreads(
  db: Db,
  cut: ThreadCut = {},
): Promise<ThreadCounts> {
  const newest = newestOf(db.orm)
  const rows = await run(
    db.orm
      .with(newest)
      .select({
        state: newest.state,
        threads: count(),
        needsYou:
          sql<number>`count(*) FILTER (WHERE ${needsYouOf(newest)})`.mapWith(
            Number,
          ),
        pullRequest:
          sql<number>`count(*) FILTER (WHERE ${hasPullRequestOf(newest)})`.mapWith(
            Number,
          ),
      })
      .from(newest)
      .innerJoin(root, eq(root.id, newest.chain))
      .leftJoin(threadViews, eq(threadViews.chain, newest.chain))
      .where(cutWhere(cut))
      .groupBy(newest.state),
  )
  const [totals] = await run(
    db.orm
      .select({
        runs: count(),
        costUsd: sql<number>`coalesce(sum(${runs.costUsd}), 0)::float8`.mapWith(
          Number,
        ),
      })
      .from(runs)
      .innerJoin(root, eq(root.id, runs.chain))
      .where(cutWhere(cut)),
  )
  const counts: ThreadCounts = {
    states: {
      queued: 0,
      running: 0,
      waiting: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
    },
    threads: 0,
    needsYou: 0,
    pullRequest: 0,
    runs: totals?.runs ?? 0,
    costUsd: totals?.costUsd ?? 0,
  }
  for (const row of rows) {
    if (isRunState(row.state)) counts.states[row.state] = row.threads
    counts.threads += row.threads
    counts.needsYou += row.needsYou
    counts.pullRequest += row.pullRequest
  }
  return counts
}

/**
 * Notes that the owner opened the thread now, so its failure leaves "Needs
 * you". False when no thread has this chain.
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
 * The thread of a run for the live stream: the title of its first run, and
 * the number of runs of the thread up to this one.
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
        title: root.title,
        runs: sql<number>`(
          SELECT count(*) FROM ${runs}
          WHERE ${runs.chain} = ${self.chain}
            AND (${runs.createdAt}, ${runs.number}) <= (${self.createdAt}, ${self.number})
        )`.mapWith(Number),
      })
      .from(self)
      .innerJoin(root, eq(root.id, self.chain))
      .where(eq(self.id, runId)),
  )
  return row ?? null
}
