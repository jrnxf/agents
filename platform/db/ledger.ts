// The queries of the tool call ledger (spec 5.6). The logic is in
// platform/runtime/ledger.ts and platform/runs/interrupted.ts.

import type { PoolClient } from "pg"

import type { ToolEffect } from "../define"
import type { JsonObject, StoredEvent } from "../runtime/events"
import { openApprovalsIn, type NewApproval } from "./approvals"
import type { Db } from "./pool"
import { inTransaction, type RunRecord } from "./runs"

export type ToolCallState =
  | "started"
  | "done"
  | "failed"
  | "interrupted"
  | "not_applied"
  | "asked"
  | "abandoned"

export type ToolCallSource = "handler" | "reconcile"

export type ToolCallRecord = {
  runId: string
  toolUseId: string
  toolName: string
  effect: ToolEffect
  /** The input of the model without `reason`. */
  input: JsonObject
  attempt: number
  state: ToolCallState
  source: ToolCallSource | null
  /** The text that the model gets for the call. */
  output: string | null
  isError: boolean
  /** The first line of the error of a failed handler. */
  error: string | null
  /** The note of the owner for an abandoned call. */
  note: string | null
  startedAt: Date
  endedAt: Date | null
}

export type NewToolCall = {
  runId: string
  toolUseId: string
  toolName: string
  effect: ToolEffect
  input: JsonObject
}

/** The end of one run of the handler, or of a reconcile. */
export type ToolCallEnd = {
  state: "done" | "failed"
  source: ToolCallSource
  output: string
  isError: boolean
  error: string | null
}

type ToolCallRow = {
  run_id: string
  tool_use_id: string
  tool_name: string
  effect: ToolEffect
  input: JsonObject
  attempt: number
  state: ToolCallState
  source: ToolCallSource | null
  output: string | null
  is_error: boolean
  error: string | null
  note: string | null
  started_at: Date
  ended_at: Date | null
}

function toToolCall(row: ToolCallRow): ToolCallRecord {
  return {
    runId: row.run_id,
    toolUseId: row.tool_use_id,
    toolName: row.tool_name,
    effect: row.effect,
    input: row.input,
    attempt: row.attempt,
    state: row.state,
    source: row.source,
    output: row.output,
    isError: row.is_error,
    error: row.error,
    note: row.note,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  }
}

function first(rows: ToolCallRow[]): ToolCallRecord | null {
  const row = rows[0]
  return row ? toToolCall(row) : null
}

/**
 * Writes the start of a call. A call id that the ledger has already is not
 * written again: the result is then the row that it has.
 */
export async function beginToolCall(
  db: Db,
  call: NewToolCall
): Promise<{ begun: boolean; call: ToolCallRecord }> {
  const inserted = await db.query<ToolCallRow>(
    `INSERT INTO tool_calls (run_id, tool_use_id, tool_name, effect, input)
     VALUES ($1, $2, $3, $4, $5::json)
     ON CONFLICT (run_id, tool_use_id) DO NOTHING
     RETURNING *`,
    [
      call.runId,
      call.toolUseId,
      call.toolName,
      call.effect,
      JSON.stringify(call.input),
    ]
  )
  const begun = first(inserted)
  if (begun !== null) return { begun: true, call: begun }
  const known = await getToolCall(db, call.runId, call.toolUseId)
  if (known === null) throw new Error("The tool call is gone.")
  return { begun: false, call: known }
}

/**
 * Starts the next attempt of a read call that has no result. Null when the
 * call is not at that attempt in one of those states any more, so two
 * callers cannot both start it.
 */
export async function restartReadCall(
  db: Db,
  runId: string,
  toolUseId: string,
  attempt: number
): Promise<ToolCallRecord | null> {
  const rows = await db.query<ToolCallRow>(
    `UPDATE tool_calls SET attempt = attempt + 1, state = 'started',
       started_at = now(), ended_at = NULL
     WHERE run_id = $1 AND tool_use_id = $2 AND attempt = $3
       AND effect = 'read' AND state IN ('started', 'interrupted')
     RETURNING *`,
    [runId, toolUseId, attempt]
  )
  return first(rows)
}

/**
 * Writes the result of an attempt. Null when the call is not in `started`
 * at that attempt, and then nothing is written.
 */
export async function finishToolCall(
  db: Db,
  runId: string,
  toolUseId: string,
  attempt: number,
  end: ToolCallEnd
): Promise<ToolCallRecord | null> {
  const rows = await db.query<ToolCallRow>(
    `UPDATE tool_calls SET state = $4, source = $5, output = $6,
       is_error = $7, error = $8, ended_at = now()
     WHERE run_id = $1 AND tool_use_id = $2 AND attempt = $3
       AND state = 'started'
     RETURNING *`,
    [
      runId,
      toolUseId,
      attempt,
      end.state,
      end.source,
      end.output,
      end.isError,
      end.error,
    ]
  )
  return first(rows)
}

export async function getToolCall(
  db: Db,
  runId: string,
  toolUseId: string
): Promise<ToolCallRecord | null> {
  const rows = await db.query<ToolCallRow>(
    "SELECT * FROM tool_calls WHERE run_id = $1 AND tool_use_id = $2",
    [runId, toolUseId]
  )
  return first(rows)
}

/**
 * The URL of the last pull request that `pr.open` of the run opened, from the
 * result that the service itself recorded, or null (M4 6.7). A retry from
 * the failed step works on a copy of the workspace of the failed run, and does
 * not call `pr.open` again for a pull request that the failed run opened, so
 * the run that it retries counts too. A retry from the start makes a new
 * workspace and a new branch, so the chain stops there.
 */
/** The run that a retry from the failed step forked, or null. */
const FORKED_FROM = `CASE WHEN trigger_kind = 'retry'
  AND trigger_detail->>'from' = 'step' THEN retry_of END`

export async function openedPullRequest(
  db: Db,
  runId: string
): Promise<string | null> {
  const rows = await db.query<{ output: string }>(
    `WITH RECURSIVE chain (id, forked_from) AS (
       SELECT id, ${FORKED_FROM} FROM runs WHERE id = $1
       UNION
       SELECT r.id, ${FORKED_FROM} FROM runs r JOIN chain c ON r.id = c.forked_from
     )
     SELECT output FROM tool_calls
     WHERE run_id IN (SELECT id FROM chain) AND tool_name = 'pr.open'
       AND state = 'done' AND NOT is_error AND output IS NOT NULL
     ORDER BY ended_at DESC LIMIT 1`,
    [runId]
  )
  const output = rows[0]?.output
  if (output === undefined) return null
  try {
    const { url } = JSON.parse(output) as { url?: unknown }
    return typeof url === "string" ? url : null
  } catch {
    return null
  }
}

/** The calls of a run, in the order of their first start. */
export async function listToolCalls(
  db: Db,
  runId: string
): Promise<ToolCallRecord[]> {
  const rows = await db.query<ToolCallRow>(
    "SELECT * FROM tool_calls WHERE run_id = $1 ORDER BY started_at, tool_use_id",
    [runId]
  )
  return rows.map(toToolCall)
}

/**
 * The calls of a run with a start and no result, in the order of their
 * start. Recovery (T31) settles these before the run goes on.
 */
export async function listOpenToolCalls(
  db: Db,
  runId: string
): Promise<ToolCallRecord[]> {
  const rows = await db.query<ToolCallRow>(
    `SELECT * FROM tool_calls WHERE run_id = $1 AND state = 'started'
     ORDER BY started_at, tool_use_id`,
    [runId]
  )
  return rows.map(toToolCall)
}

/**
 * Ends a call that has no result, after a crash: a read is interrupted, a
 * write took effect (with the result of the reconcile) or did not, or its
 * reconcile could not check and the call failed. Null when
 * the call is not in `started` any more.
 */
export async function settleToolCall(
  db: Db,
  runId: string,
  toolUseId: string,
  to: { state: "interrupted" | "not_applied" } | ToolCallEnd
): Promise<ToolCallRecord | null> {
  const end =
    to.state === "done" || to.state === "failed"
      ? to
      : { source: null, output: null, isError: false, error: null }
  const rows = await db.query<ToolCallRow>(
    `UPDATE tool_calls SET state = $3, source = $4, output = $5,
       is_error = $6, error = $7, ended_at = now()
     WHERE run_id = $1 AND tool_use_id = $2 AND state = 'started'
     RETURNING *`,
    [runId, toolUseId, to.state, end.source, end.output, end.isError, end.error]
  )
  return first(rows)
}

async function askIn(
  client: PoolClient,
  runId: string,
  toolUseId: string
): Promise<void> {
  const { rowCount } = await client.query(
    `UPDATE tool_calls SET state = 'asked', ended_at = now()
     WHERE run_id = $1 AND tool_use_id = $2 AND state = 'started'
       AND effect = 'write'`,
    [runId, toolUseId]
  )
  if (rowCount !== 1) {
    throw new Error(`The call ${toolUseId} has no open start to ask about.`)
  }
}

/**
 * Asks the owner if each write call runs again: the calls move to `asked`,
 * and their rerun approvals open as one wait of the run, which moves to
 * `waiting`. All in one transaction.
 */
export async function askToRerun(
  db: Db,
  runId: string,
  approvals: readonly Omit<NewApproval, "kind">[]
): Promise<{ run: RunRecord; events: StoredEvent[] }> {
  return inTransaction(db, async (client) => {
    const opened = await openApprovalsIn(
      client,
      runId,
      approvals.map((approval) => ({ ...approval, kind: "rerun" as const }))
    )
    for (const approval of approvals) {
      await askIn(client, runId, approval.toolUseId)
    }
    return opened
  })
}

/**
 * Takes the approved rerun of a call and starts its next attempt, in one
 * transaction, so the handler runs one time for one answer. Null when the
 * call has no approved rerun left.
 */
export async function claimRerun(
  db: Db,
  runId: string,
  toolUseId: string
): Promise<{
  call: ToolCallRecord
  approved: { input: JsonObject; commit: string | null }
} | null> {
  return inTransaction(db, async (client) => {
    const taken = await client.query<{
      input: JsonObject
      commit_sha: string | null
    }>(
      `UPDATE approvals SET uses = 1
       WHERE run_id = $1 AND tool_use_id = $2 AND kind = 'rerun'
         AND state = 'approved' AND uses = 0
       RETURNING input, commit_sha`,
      [runId, toolUseId]
    )
    const answer = taken.rows[0]
    if (taken.rowCount !== 1 || answer === undefined) return null
    const { rows } = await client.query<ToolCallRow>(
      `UPDATE tool_calls SET attempt = attempt + 1, state = 'started',
         started_at = now(), ended_at = NULL
       WHERE run_id = $1 AND tool_use_id = $2 AND state = 'asked'
       RETURNING *`,
      [runId, toolUseId]
    )
    const call = first(rows)
    if (call === null) {
      throw new Error(`The call ${toolUseId} is not waiting for a rerun.`)
    }
    return {
      call,
      approved: { input: answer.input, commit: answer.commit_sha },
    }
  })
}

/**
 * Ends a call that the owner chose not to run again, with the note of the
 * owner, and uses the denied rerun. Null when the call has no denied rerun
 * left.
 */
export async function abandonToolCall(
  db: Db,
  runId: string,
  toolUseId: string
): Promise<ToolCallRecord | null> {
  return inTransaction(db, async (client) => {
    const taken = await client.query<{ note: string | null }>(
      `UPDATE approvals SET uses = 1
       WHERE run_id = $1 AND tool_use_id = $2 AND kind = 'rerun'
         AND state = 'denied' AND uses = 0
       RETURNING note`,
      [runId, toolUseId]
    )
    const answer = taken.rows[0]
    if (answer === undefined) return null
    const { rows } = await client.query<ToolCallRow>(
      `UPDATE tool_calls SET state = 'abandoned', note = $3, ended_at = now()
       WHERE run_id = $1 AND tool_use_id = $2 AND state = 'asked'
       RETURNING *`,
      [runId, toolUseId, answer.note]
    )
    const call = first(rows)
    if (call === null) {
      throw new Error(`The call ${toolUseId} is not waiting for a rerun.`)
    }
    return call
  })
}

/** The calls of a run that wait for the answer of the owner on a rerun. */
export async function listAskedToolCalls(
  db: Db,
  runId: string
): Promise<ToolCallRecord[]> {
  const rows = await db.query<ToolCallRow>(
    `SELECT * FROM tool_calls WHERE run_id = $1 AND state = 'asked'
     ORDER BY started_at, tool_use_id`,
    [runId]
  )
  return rows.map(toToolCall)
}
