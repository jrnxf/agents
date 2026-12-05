// The records of the model proxy (M4 6.11): one row for each request of a
// sandbox, allowed or refused. 0032_model_requests.sql has the table.
//
// The records are the one source of the cost of a sandbox run. The insert
// of a record adds its cost and its tokens to the run row in the same
// statement, so every reader of runs.cost_usd reads the records, and a
// record that is written twice counts once.

import { desc, eq, sql } from "drizzle-orm"

import type { Pool } from "../define"
import { run, type Db } from "./pool"
import { modelRequests, runs } from "./schema"

export type ModelRefusal = "endpoint" | "model" | "feature" | "cap" | "busy"

export type ModelRequestRecord = {
  /** Made by the proxy before the send. A second write of it adds nothing. */
  requestId: string
  runId: string
  path: string
  /** Null when the body named no model, or the path was refused first. */
  model: string | null
  status: number
  refusal: ModelRefusal | null
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** The 5-minute and the 1-hour cache writes together. */
  cacheWriteTokens: number
  costUsd: number
  durationMs: number
  /** The error text of the model API. It must hold no credential. */
  error: string | null
  /** The pool whose credential the proxy sent. */
  pool?: Pool | null
  /**
   * The `error.type` of the JSON error body, or the type of a refusal of
   * the proxy. Never parsed from the text.
   */
  errorType?: string | null
  /** The `request-id` reply header of the model API. */
  upstreamRequestId?: string | null
}

/**
 * Writes a record, and adds its cost and its tokens to its run. A record
 * whose request id is in the table already changes nothing, so a write that
 * is tried again after an error cannot count a cost twice.
 */
export async function insertModelRequest(
  db: Db,
  record: ModelRequestRecord
): Promise<void> {
  const added = db.orm.$with("added").as(
    db.orm
      .insert(modelRequests)
      .values({ ...record, durationMs: Math.round(record.durationMs) })
      .onConflictDoNothing({ target: modelRequests.requestId })
      .returning({
        runId: modelRequests.runId,
        inputTokens: modelRequests.inputTokens,
        outputTokens: modelRequests.outputTokens,
        cacheReadTokens: modelRequests.cacheReadTokens,
        cacheWriteTokens: modelRequests.cacheWriteTokens,
        costUsd: modelRequests.costUsd,
      })
  )
  await run(
    db.orm
      .with(added)
      .update(runs)
      .set({
        costUsd: sql`${runs.costUsd} + ${added.costUsd}`,
        inputTokens: sql`${runs.inputTokens} + ${added.inputTokens}`,
        outputTokens: sql`${runs.outputTokens} + ${added.outputTokens}`,
        cacheReadTokens: sql`${runs.cacheReadTokens} + ${added.cacheReadTokens}`,
        cacheCreationTokens: sql`${runs.cacheCreationTokens} + ${added.cacheWriteTokens}`,
      })
      .from(added)
      .where(eq(runs.id, added.runId))
  )
}

/** The model spend of one run, from the records of its proxy. */
export type ModelSpend = {
  /** The sum of the cost of the replies, in USD at API prices. */
  usd: number
  /** The count of requests that the proxy did not refuse, failed ones too. */
  requests: number
}

export async function readModelSpend(
  db: Db,
  runId: string
): Promise<ModelSpend> {
  const [row] = await run(
    db.orm
      .select({
        usd: sql<string>`coalesce(sum(${modelRequests.costUsd}), 0)`,
        requests: sql<number>`(count(*) FILTER (WHERE ${modelRequests.refusal} IS NULL))::int`,
      })
      .from(modelRequests)
      .where(eq(modelRequests.runId, runId))
  )
  return { usd: Number(row?.usd ?? 0), requests: row?.requests ?? 0 }
}

/** A request record as the run page and the failure cause read it. */
export type ModelRequestRow = {
  requestId: string
  at: Date
  path: string
  model: string | null
  status: number
  refusal: ModelRefusal | null
  pool: Pool | null
  errorType: string | null
  upstreamRequestId: string | null
  error: string | null
}

const rowColumns = {
  requestId: modelRequests.requestId,
  at: modelRequests.at,
  path: modelRequests.path,
  model: modelRequests.model,
  status: modelRequests.status,
  refusal: modelRequests.refusal,
  pool: modelRequests.pool,
  errorType: modelRequests.errorType,
  upstreamRequestId: modelRequests.upstreamRequestId,
  error: modelRequests.error,
}

/**
 * The last request record of a run, by its insert order. Null when the run
 * made no request.
 */
export async function readLastModelRequest(
  db: Db,
  runId: string
): Promise<ModelRequestRow | null> {
  const [row] = await run(
    db.orm
      .select(rowColumns)
      .from(modelRequests)
      .where(eq(modelRequests.runId, runId))
      .orderBy(desc(modelRequests.id))
      .limit(1)
  )
  // The CHECKs of the table hold refusal and pool to their unions.
  return (row as ModelRequestRow | undefined) ?? null
}

/** One request record by its id, or null. */
export async function readModelRequest(
  db: Db,
  requestId: string
): Promise<ModelRequestRow | null> {
  const [row] = await run(
    db.orm
      .select(rowColumns)
      .from(modelRequests)
      .where(eq(modelRequests.requestId, requestId))
  )
  // The CHECKs of the table hold refusal and pool to their unions.
  return (row as ModelRequestRow | undefined) ?? null
}
