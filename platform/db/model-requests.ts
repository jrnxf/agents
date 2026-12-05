// The records of the model proxy (M4 6.11): one row for each request of a
// sandbox, allowed or refused. 0032_model_requests.sql has the table.

import { eq, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { modelRequests } from "./schema"

export type ModelRefusal = "endpoint" | "model" | "feature" | "cap" | "busy"

export type ModelRequestRecord = {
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
}

export async function insertModelRequest(
  db: Db,
  record: ModelRequestRecord
): Promise<void> {
  await run(
    db.orm.insert(modelRequests).values({
      ...record,
      durationMs: Math.round(record.durationMs),
    })
  )
}

/** The model spend of one run, from the records of its proxy. */
export type ModelSpend = {
  /** The sum of the cost of the replies, in USD at API prices. */
  usd: number
  /** The count of requests that the proxy did not refuse, failed ones too. */
  requests: number
  /** True when the proxy refused a request of the run for its spend cap. */
  capReached: boolean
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
        capReached: sql<boolean>`coalesce(bool_or(${modelRequests.refusal} = 'cap'), false)`,
      })
      .from(modelRequests)
      .where(eq(modelRequests.runId, runId))
  )
  return {
    usd: Number(row?.usd ?? 0),
    requests: row?.requests ?? 0,
    capReached: row?.capReached ?? false,
  }
}
