// The records of the model proxy (M4 6.11): one row for each request of a
// sandbox, allowed or refused. 0032_model_requests.sql has the table.

import type { Db } from "./pool"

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
  await db.query(
    `INSERT INTO model_requests (run_id, path, model, status, refusal,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
       cost_usd, duration_ms, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      record.runId,
      record.path,
      record.model,
      record.status,
      record.refusal,
      record.inputTokens,
      record.outputTokens,
      record.cacheReadTokens,
      record.cacheWriteTokens,
      record.costUsd,
      Math.round(record.durationMs),
      record.error,
    ]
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
  const [row] = await db.query<{
    usd: string
    requests: number
    cap_reached: boolean
  }>(
    `SELECT coalesce(sum(cost_usd), 0) AS usd,
       (count(*) FILTER (WHERE refusal IS NULL))::int AS requests,
       coalesce(bool_or(refusal = 'cap'), false) AS cap_reached
     FROM model_requests
     WHERE run_id = $1`,
    [runId]
  )
  return {
    usd: Number(row?.usd ?? 0),
    requests: row?.requests ?? 0,
    capReached: row?.cap_reached ?? false,
  }
}
