// The queries of the usage budget (spec 5.10). The logic is in
// platform/budget/samples.ts. The samples are the `rate_limit.sample` events
// of the event log, through the view of 0009_usage.sql.

import { and, count, eq, gte, isNull, lt, or, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { modelPicks, runs, titleCalls } from "./schema"

import type { RunPool } from "./runs"

/** Count both pools from the plan reset, which need not be at midnight. */
export async function runsPerDay(
  db: Db,
  week: { start: Date; end: Date },
): Promise<number[]> {
  const daily = db.orm
    .select({
      day: sql<number>`floor(extract(epoch from (${runs.createdAt} - ${week.start.toISOString()}::timestamptz)) / 86400)::int`.as(
        "day",
      ),
    })
    .from(runs)
    .where(and(gte(runs.createdAt, week.start), lt(runs.createdAt, week.end)))
    .as("daily")
  const rows = await run(
    db.orm
      .select({ day: daily.day, total: count() })
      .from(daily)
      .groupBy(daily.day),
  )
  const counts = Array<number>(7).fill(0)
  for (const row of rows) counts[row.day] = row.total
  return counts
}

/** One window of one rate_limit_event. */
export type UsageSample = {
  runId: string
  seq: number
  /** The window name, such as "seven_day". Null when the event named none. */
  window: string | null
  /** A fraction from 0 to 1. Null when the event held no value. */
  utilization: number | null
  resetsAt: Date | null
  status: string
  /** When the event log stored the event. */
  sampledAt: Date
}

type SampleRow = {
  run_id: string
  seq: number
  window_name: string | null
  utilization: number | null
  resets_at: Date | null
  status: string
  sampled_at: Date
}

function toSample(row: SampleRow): UsageSample {
  return {
    runId: row.run_id,
    seq: row.seq,
    window: row.window_name,
    utilization: row.utilization,
    resetsAt: row.resets_at,
    status: row.status,
    sampledAt: row.sampled_at,
  }
}

/** The query of latestWindowSamples. $1 is the pool, or null for all pools. */
export const latestWindowSamplesSql = `WITH RECURSIVE names(name) AS (
       (SELECT window_name FROM usage_samples
        WHERE window_name IS NOT NULL
        ORDER BY window_name LIMIT 1)
       UNION ALL
       SELECT (SELECT window_name FROM usage_samples
               WHERE window_name > n.name
               ORDER BY window_name LIMIT 1)
       FROM names n WHERE n.name IS NOT NULL
     )
     SELECT s.*
     FROM names n
     CROSS JOIN LATERAL (
       SELECT u.*
       FROM usage_samples u
       JOIN runs r ON r.id = u.run_id
       WHERE u.window_name = n.name
         AND ($1::text IS NULL OR r.pool = $1)
       ORDER BY u.sampled_at DESC, u.seq DESC
       LIMIT 1
     ) s
     WHERE n.name IS NOT NULL
     ORDER BY s.window_name`

/**
 * The newest sample of each named window, by window name. With `pool`, only
 * the samples of the runs of that pool count. The budget reads the plan
 * windows from plan-pool runs only, so a sample that an API-pool run gets
 * does not hide a newer state of the plan.
 */
export async function latestWindowSamples(
  db: Db,
  filter: { pool?: RunPool } = {},
): Promise<UsageSample[]> {
  // A loose scan lists the window names on the index, then one index probe
  // for each name reads its newest sample. The cost follows the number of
  // windows (a handful), not the number of samples ever stored.
  // Drizzle has no recursive CTE for the loose scan.
  // oxlint-disable-next-line agents/no-raw-sql -- no Drizzle form
  const rows = await db.query<SampleRow>(latestWindowSamplesSql, [
    filter.pool ?? null,
  ])
  return rows.map(toSample)
}

/**
 * The sum of the run cost of each agent in one pool, in the current period,
 * which starts at `since`. A run counts in the period where it ended. A run
 * that has not ended counts in the current period, as its live stream does,
 * so a run that crosses into a new period counts there from its first moment
 * to its end. The period has no upper bound: a run can end in the same
 * millisecond as the clock of the service, and Postgres keeps microseconds.
 * The cost is an estimate (risk R8). An agent with no run is not in the map.
 *
 * The cost of a sandbox run is the sum of the records of its model proxy
 * (M4 6.11): the insert of each record adds its cost to `runs.cost_usd`.
 * The router of the model pick counts too, in the period of its pick (model
 * pick spec 5), and so does each title call of a thread (needs-you sidebar,
 * issue 05).
 */
export async function sumCostByAgent(
  db: Db,
  range: { pool: RunPool; since: Date },
): Promise<Map<string, number>> {
  const rows = await run(
    db.orm
      .select({
        agentId: runs.agentId,
        costUsd: sql<string>`sum(${runs.costUsd})`,
      })
      .from(runs)
      .where(
        and(
          eq(runs.pool, range.pool),
          or(isNull(runs.endedAt), gte(runs.endedAt, range.since)),
        ),
      )
      .groupBy(runs.agentId),
  )
  const picks = await run(
    db.orm
      .select({
        agentId: modelPicks.agentId,
        usd: sql<string>`sum(${modelPicks.usd})`,
      })
      .from(modelPicks)
      .where(
        and(
          eq(modelPicks.pool, range.pool),
          gte(modelPicks.createdAt, range.since),
        ),
      )
      .groupBy(modelPicks.agentId),
  )
  const titles = await run(
    db.orm
      .select({
        agentId: titleCalls.agentId,
        usd: sql<string>`sum(${titleCalls.usd})`,
      })
      .from(titleCalls)
      .where(
        and(
          eq(titleCalls.pool, range.pool),
          gte(titleCalls.createdAt, range.since),
        ),
      )
      .groupBy(titleCalls.agentId),
  )
  const sums = new Map(rows.map((row) => [row.agentId, Number(row.costUsd)]))
  for (const extra of [...picks, ...titles]) {
    const usd = Number(extra.usd)
    if (usd > 0) sums.set(extra.agentId, (sums.get(extra.agentId) ?? 0) + usd)
  }
  return sums
}
