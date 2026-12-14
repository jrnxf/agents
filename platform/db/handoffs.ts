// The queries of handoff offers (findings spec 5.9): the run that took an
// offer, the dismiss of the owner, and the open offers for Home.

import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  notExists,
  sql,
} from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"

import { run, type Db } from "./pool"
import { toRun, type RunRecord } from "./runs"
import { runs } from "./schema"

/** The run that took an offer: the first run that names it. */
export type HandoffTaker = { runId: string; number: number }

/**
 * The first run that names each of these runs in `handoff_from`. A retry of
 * a taken handoff keeps `handoff_from`, so the first one is the take.
 */
export async function handoffTakers(
  db: Db,
  ids: readonly string[],
): Promise<Map<string, HandoffTaker>> {
  if (ids.length === 0) return new Map()
  const rows = await run(
    db.orm
      .selectDistinctOn([runs.handoffFrom], {
        from: runs.handoffFrom,
        runId: runs.id,
        number: runs.number,
      })
      .from(runs)
      .where(inArray(runs.handoffFrom, [...ids]))
      .orderBy(runs.handoffFrom, runs.createdAt, runs.number),
  )
  const takers = new Map<string, HandoffTaker>()
  for (const row of rows) {
    if (row.from !== null) {
      takers.set(row.from, { runId: row.runId, number: row.number })
    }
  }
  return takers
}

/**
 * Records the dismiss of the offer of a passed run. A second dismiss keeps
 * the first time. Null when the run offers no handoff.
 */
export async function dismissHandoff(
  db: Db,
  runId: string,
  at: Date = new Date(),
): Promise<RunRecord | null> {
  const [row] = await run(
    db.orm
      .update(runs)
      .set({
        handoffDismissedAt: sql`coalesce(${runs.handoffDismissedAt}, ${at.toISOString()}::timestamptz)`,
      })
      .where(
        and(
          eq(runs.id, runId),
          eq(runs.state, "succeeded"),
          isNotNull(runs.handoffTask),
        ),
      )
      .returning(),
  )
  if (row === undefined) return null
  return toRun(row)
}

/**
 * The passed runs with an offer that no run took and the owner did not
 * dismiss, that ended at `since` or later, newest first.
 */
export async function listOfferRuns(
  db: Db,
  options: { since: Date; limit: number },
): Promise<RunRecord[]> {
  const taker = alias(runs, "taker")
  const rows = await run(
    db.orm
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.state, "succeeded"),
          isNotNull(runs.handoffTask),
          isNull(runs.handoffDismissedAt),
          gte(runs.endedAt, options.since),
          notExists(
            db.orm
              .select({ id: taker.id })
              .from(taker)
              .where(eq(taker.handoffFrom, runs.id)),
          ),
        ),
      )
      .orderBy(desc(runs.endedAt), desc(runs.id))
      .limit(options.limit),
  )
  return rows.map(toRun)
}
