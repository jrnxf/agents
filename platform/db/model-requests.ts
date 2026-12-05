// The records of the model proxy (M4 6.11): one row for each request of a
// sandbox, allowed or refused. 0032_model_requests.sql has the table.
//
// The records are the one source of the cost of a sandbox run. The insert
// of a record adds its cost and its tokens to the run row in the same
// statement, so every reader of runs.cost_usd reads the records, and a
// record that is written twice counts once.

import type { Db } from "./pool"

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
  await db.query(
    `WITH added AS (
       INSERT INTO model_requests (request_id, run_id, path, model, status,
         refusal, input_tokens, output_tokens, cache_read_tokens,
         cache_write_tokens, cost_usd, duration_ms, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (request_id) DO NOTHING
       RETURNING run_id, input_tokens, output_tokens, cache_read_tokens,
         cache_write_tokens, cost_usd
     )
     UPDATE runs r
     SET cost_usd = r.cost_usd + added.cost_usd,
       input_tokens = r.input_tokens + added.input_tokens,
       output_tokens = r.output_tokens + added.output_tokens,
       cache_read_tokens = r.cache_read_tokens + added.cache_read_tokens,
       cache_creation_tokens = r.cache_creation_tokens + added.cache_write_tokens
     FROM added
     WHERE r.id = added.run_id`,
    [
      record.requestId,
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
}

export async function readModelSpend(
  db: Db,
  runId: string
): Promise<ModelSpend> {
  const [row] = await db.query<{ usd: string; requests: number }>(
    `SELECT coalesce(sum(cost_usd), 0) AS usd,
       (count(*) FILTER (WHERE refusal IS NULL))::int AS requests
     FROM model_requests
     WHERE run_id = $1`,
    [runId]
  )
  return { usd: Number(row?.usd ?? 0), requests: row?.requests ?? 0 }
}
