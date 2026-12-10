// The picks of the router (model pick spec 5, 9). 0055_model_picks.sql has
// the table. The outcome of a pick is the run that points to it, so the
// report joins the runs and the ticket claims and keeps no outcome table.

import { and, avg, count, eq, gte, isNotNull, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { modelPicks, runs, ticketClaims } from "./schema"

import type { Effort, Pool } from "../define"

export type PickSource = "start_form" | "ticket" | "first_stream"

export type NewModelPick = {
  agentId: string
  pool: Pool
  source: PickSource
  routerModel: string
  model: string
  effort: Effort
  reason: string
  fallback: boolean
  usd: number
  inputTokens: number
  outputTokens: number
  durationMs: number
}

export type StoredModelPick = {
  id: string
  agentId: string
  routerModel: string
  model: string
  effort: Effort
  reason: string
  fallback: boolean
  overridden: boolean
}

export async function insertModelPick(
  db: Db,
  pick: NewModelPick,
): Promise<string> {
  const [row] = await run(
    db.orm
      .insert(modelPicks)
      .values({ ...pick, durationMs: Math.round(pick.durationMs) })
      .returning({ id: modelPicks.id }),
  )
  if (row === undefined) throw new Error("The model pick was not stored.")
  return row.id
}

const pickFields = {
  id: modelPicks.id,
  agentId: modelPicks.agentId,
  routerModel: modelPicks.routerModel,
  model: modelPicks.model,
  effort: modelPicks.effort,
  reason: modelPicks.reason,
  fallback: modelPicks.fallback,
  overridden: modelPicks.overridden,
}

type PickRow = Omit<StoredModelPick, "effort"> & { effort: string }

function toPick(row: PickRow): StoredModelPick {
  return { ...row, effort: row.effort as Effort }
}

export async function getModelPick(
  db: Db,
  id: string,
): Promise<StoredModelPick | undefined> {
  const [row] = await run(
    db.orm.select(pickFields).from(modelPicks).where(eq(modelPicks.id, id)),
  )
  return row && toPick(row)
}

/** The pick of each of `ids`, by id. */
export async function getModelPicks(
  db: Db,
  ids: readonly string[],
): Promise<Map<string, StoredModelPick>> {
  if (ids.length === 0) return new Map()
  const rows = await run(
    db.orm
      .select(pickFields)
      .from(modelPicks)
      .where(
        sql`${modelPicks.id} = ANY(${sql.param([...new Set(ids)])}::uuid[])`,
      ),
  )
  return new Map(rows.map((row) => [row.id, toPick(row)]))
}

/** The owner changed the pick before the run started (model pick spec 6). */
export async function markPickOverridden(db: Db, id: string): Promise<void> {
  await run(
    db.orm
      .update(modelPicks)
      .set({ overridden: true })
      .where(eq(modelPicks.id, id)),
  )
}

/** One line of `agents model-picks`: the picked runs of one model. */
export type ModelPickReportRow = {
  model: string
  runs: number
  fallbacks: number
  overrides: number
  meanUsd: number
  succeeded: number
  /** The runs of a ticket, and of those the ones merged at attempt 1. */
  ticketRuns: number
  firstMerges: number
}

/**
 * Per model: the runs that a pick started since `since`, by the model that
 * the run used. A ticket merged on the first attempt has a `done` claim at
 * attempt 1 whose run is the picked run.
 */
export async function modelPickReport(
  db: Db,
  since: Date,
): Promise<ModelPickReportRow[]> {
  const rows = await run(
    db.orm
      .select({
        model: sql<string>`coalesce(${runs.model}, ${modelPicks.model})`,
        runs: count(),
        fallbacks: sql<number>`count(*) FILTER (WHERE ${modelPicks.fallback})::int`,
        overrides: sql<number>`count(*) FILTER (WHERE ${modelPicks.overridden})::int`,
        meanUsd: avg(runs.costUsd),
        succeeded: sql<number>`count(*) FILTER (WHERE ${runs.state} = 'succeeded')::int`,
        ticketRuns: sql<number>`count(*) FILTER (WHERE ${runs.ticketIssue} IS NOT NULL)::int`,
        firstMerges: sql<number>`count(*) FILTER (WHERE ${ticketClaims.state} = 'done' AND ${ticketClaims.attempt} = 1)::int`,
      })
      .from(runs)
      .innerJoin(modelPicks, eq(modelPicks.id, runs.modelPickId))
      .leftJoin(ticketClaims, eq(ticketClaims.runId, runs.id))
      .where(and(isNotNull(runs.modelPickId), gte(runs.createdAt, since)))
      .groupBy(sql`1`)
      .orderBy(sql`1`),
  )
  return rows.map((row) => ({
    ...row,
    runs: Number(row.runs),
    meanUsd: Number(row.meanUsd ?? 0),
  }))
}
