// The queries of approvals (spec 5.7). Each write that changes what the
// transcript shows also appends its event in the same transaction, so the
// table and the event log cannot disagree.

import type { PoolClient } from "pg"

import {
  InvalidRunMoveError,
  isTerminalState,
  type MoveDetail,
  type RunState,
} from "../runs/lifecycle"
import type {
  ApprovalField,
  ApprovalState,
  JsonObject,
  StoredEvent,
} from "../runtime/events"
import type { Db } from "./pool"
import { settleTicketClaimIn, type TicketClaim } from "./tickets"
import {
  appendServiceEventsIn,
  inTransaction,
  lockRunIn,
  moveRunIn,
  readPendingNotesIn,
  type RunRecord,
} from "./runs"

/**
 * A call approval asks before an `ask` call runs (spec 5.7). A rerun
 * approval asks if an interrupted write call runs again (spec 5.6). A budget
 * approval asks if a run goes on past its budget or the ceiling, or waits
 * for the reset of the plan after a rejection (spec 5.10). Only a call
 * approval answers a repeat call of the model.
 */
export type ApprovalKind = "call" | "rerun" | "budget"

export type ApprovalRecord = {
  id: string
  runId: string
  kind: ApprovalKind
  /** The wait of the run that opened it: 1 for the first wait. */
  wait: number
  step: number | null
  toolName: string
  toolUseId: string
  /** The input without `reason`. */
  input: JsonObject
  reason: string | null
  question: string
  effect: string
  fields: ApprovalField[]
  body: string | null
  /**
   * The commit that the service imported for the card, which the approval
   * binds to (M4 6.7). Null for a tool whose card names no commit.
   */
  commit: string | null
  /** The calls of the wait that this one answer covers. */
  calls: number
  /** The repeat calls that took the answer. */
  uses: number
  state: ApprovalState
  note: string | null
  /** When the service answers it by itself, or null. */
  resumeAt: Date | null
  createdAt: Date
  answeredAt: Date | null
}

/** An approval to open, with the view of the tool already built. */
export type NewApproval = {
  /** The default is "call". */
  kind?: ApprovalKind
  toolName: string
  toolUseId: string
  input: JsonObject
  matchKey: string
  reason: string | null
  question: string
  effect: string
  fields: ApprovalField[]
  body: string | null
  /** The imported commit that the card binds to. The default is none. */
  commit?: string | null
  calls: number
  /** The service approves it by itself at this time. */
  resumeAt?: Date
}

type ApprovalRow = {
  id: string
  run_id: string
  kind: ApprovalKind
  wait: number
  step: number | null
  tool_name: string
  tool_use_id: string
  input: JsonObject
  reason: string | null
  question: string
  effect: string
  fields: ApprovalField[]
  body: string | null
  commit_sha: string | null
  calls: number
  uses: number
  state: ApprovalState
  note: string | null
  resume_at: Date | null
  created_at: Date
  answered_at: Date | null
}

function toApproval(row: ApprovalRow): ApprovalRecord {
  return {
    id: row.id,
    runId: row.run_id,
    kind: row.kind,
    wait: row.wait,
    step: row.step,
    toolName: row.tool_name,
    toolUseId: row.tool_use_id,
    input: row.input,
    reason: row.reason,
    question: row.question,
    effect: row.effect,
    fields: row.fields,
    body: row.body,
    commit: row.commit_sha,
    calls: row.calls,
    uses: row.uses,
    state: row.state,
    note: row.note,
    resumeAt: row.resume_at,
    createdAt: row.created_at,
    answeredAt: row.answered_at,
  }
}

/** The approvals of a run, in the order of the waits and the calls. */
export async function listApprovals(
  db: Db,
  runId: string
): Promise<ApprovalRecord[]> {
  const rows = await db.query<ApprovalRow>(
    "SELECT * FROM approvals WHERE run_id = $1 ORDER BY wait, position",
    [runId]
  )
  return rows.map(toApproval)
}

/**
 * Opens the approvals of the deferred calls of a stream as a new wait,
 * appends their events, and moves the run to `waiting`, in one transaction.
 */
export async function openApprovals(
  db: Db,
  runId: string,
  approvals: readonly NewApproval[]
): Promise<{ run: RunRecord; events: StoredEvent[] }> {
  return inTransaction(db, (client) =>
    openApprovalsIn(client, runId, approvals)
  )
}

/** openApprovals in a transaction of the caller. */
export async function openApprovalsIn(
  client: PoolClient,
  runId: string,
  approvals: readonly NewApproval[]
): Promise<{ run: RunRecord; events: StoredEvent[] }> {
  await lockRunIn(client, runId)
  const last = await client.query<{ wait: number }>(
    "SELECT COALESCE(MAX(wait), 0) AS wait FROM approvals WHERE run_id = $1",
    [runId]
  )
  const wait = (last.rows[0]?.wait ?? 0) + 1
  const opened: ApprovalRecord[] = []
  for (const [index, approval] of approvals.entries()) {
    const { rows } = await client.query<ApprovalRow>(
      `INSERT INTO approvals
           (run_id, wait, position, step, tool_name, tool_use_id, input,
            match_key, reason, question, effect, fields, body, calls, kind,
            resume_at, commit_sha)
         VALUES ($1, $2, $3,
           (SELECT step FROM run_steps WHERE run_id = $1 AND tool_use_id = $4
            ORDER BY step DESC LIMIT 1),
           $5, $4, $6::json, $7, $8, $9, $10, $11::json, $12, $13, $14, $15,
           $16)
         RETURNING *`,
      [
        runId,
        wait,
        index + 1,
        approval.toolUseId,
        approval.toolName,
        JSON.stringify(approval.input),
        approval.matchKey,
        approval.reason,
        approval.question,
        approval.effect,
        JSON.stringify(approval.fields),
        approval.body,
        approval.calls,
        approval.kind ?? "call",
        approval.resumeAt ?? null,
        approval.commit ?? null,
      ]
    )
    const row = rows[0]
    if (!row) throw new Error("The insert of the approval returned no row.")
    opened.push(toApproval(row))
  }
  const events = await appendServiceEventsIn(
    client,
    runId,
    opened.map((approval) => ({
      type: "approval" as const,
      id: approval.id,
      step: approval.step,
      toolName: approval.toolName,
      toolUseId: approval.toolUseId,
      input: approval.input,
      reason: approval.reason,
      question: approval.question,
      effect: approval.effect,
      fields: approval.fields,
      body: approval.body,
      calls: approval.calls,
      state: "pending" as const,
    }))
  )
  const run = await moveRunIn(client, runId, "waiting")
  return { run, events }
}

/**
 * Takes one use of the answer for a repeat call: an answered approval of the
 * run with the same tool name and match key and a use left. An approval of
 * the same call id goes first. Null when no answer is left, and then the
 * call needs a new approval. Two calls cannot take one use.
 */
export async function takeAnswer(
  db: Db,
  runId: string,
  call: { toolName: string; matchKey: string; toolUseId: string }
): Promise<ApprovalRecord | null> {
  const rows = await db.query<ApprovalRow>(
    `UPDATE approvals SET uses = uses + 1,
       taken_by = array_append(taken_by, $4)
     WHERE id = (
       SELECT id FROM approvals
       WHERE run_id = $1 AND tool_name = $2 AND match_key = $3
         AND kind = 'call'
         AND state IN ('approved', 'denied') AND uses < calls
       ORDER BY (tool_use_id = $4) DESC, wait, position
       LIMIT 1
       FOR UPDATE
     )
     -- Checked again after a wait for the row lock, so a use is never
     -- given two times.
     AND uses < calls
     RETURNING *`,
    [runId, call.toolName, call.matchKey, call.toolUseId]
  )
  const row = rows[0]
  return row ? toApproval(row) : null
}

/**
 * The answer that a call took already, for a read that runs again after a
 * stop. It gives no new use. Only a call that took a use counts, so a forged
 * call with another id gets nothing.
 */
export async function takenAnswer(
  db: Db,
  runId: string,
  call: { toolName: string; matchKey: string; toolUseId: string }
): Promise<ApprovalRecord | null> {
  const rows = await db.query<ApprovalRow>(
    `SELECT * FROM approvals
     WHERE run_id = $1 AND tool_name = $2 AND match_key = $3
       AND $4 = ANY(taken_by) AND kind = 'call'
       AND state IN ('approved', 'denied')
     ORDER BY wait DESC, position DESC
     LIMIT 1`,
    [runId, call.toolName, call.matchKey, call.toolUseId]
  )
  const row = rows[0]
  return row ? toApproval(row) : null
}

/**
 * Gives back each approved use that a call took and never started: the
 * ledger has no row for its id. The decider takes the use before the call
 * reaches the ledger, so a stop for a deploy or a crash between the two
 * leaves the use spent on nothing. The call then comes again at the resume,
 * and finds its answer, with no second card for the owner.
 *
 * Only an approved use goes back. A denied call never reaches the ledger,
 * so a denied use stays spent. Call it only when no stream of the run is
 * live: a live stream can still start a call that took its use. Returns the
 * number of approvals that got a use back.
 */
export async function releaseCutAnswers(
  db: Db,
  runId: string
): Promise<number> {
  const rows = await db.query<{ id: string }>(
    `WITH kept AS (
       SELECT approvals.id,
              coalesce(
                array_agg(taken.call ORDER BY taken.n) FILTER (
                  WHERE EXISTS (
                    SELECT 1 FROM tool_calls
                    WHERE tool_calls.run_id = approvals.run_id
                      AND tool_calls.tool_use_id = taken.call
                  )
                ),
                '{}'
              ) AS calls
       FROM approvals,
            unnest(approvals.taken_by) WITH ORDINALITY AS taken(call, n)
       WHERE approvals.run_id = $1 AND approvals.kind = 'call'
         AND approvals.state = 'approved'
       GROUP BY approvals.id
     )
     UPDATE approvals SET
       uses = uses - (cardinality(taken_by) - cardinality(kept.calls)),
       taken_by = kept.calls
     FROM kept
     WHERE approvals.id = kept.id
       AND cardinality(kept.calls) < cardinality(approvals.taken_by)
     RETURNING approvals.id`,
    [runId]
  )
  return rows.length
}

export type AnswerResult =
  | { kind: "not_found" }
  | { kind: "run_ended"; run: RunRecord }
  | { kind: "not_waiting"; run: RunRecord }
  | { kind: "already_answered"; approval: ApprovalRecord }
  | {
      kind: "answered"
      approval: ApprovalRecord
      run: RunRecord
      event: StoredEvent
      /** The approvals of the run that still wait for the owner. */
      pendingLeft: number
    }

/**
 * Stores the answer of the owner and its event. The note is the notes that
 * the owner sent while the run waited, then the typed note. The event takes
 * those notes, so the next answer does not get them again.
 */
export async function answerApproval(
  db: Db,
  approvalId: string,
  answer: { state: "approved" | "denied"; note: string | null }
): Promise<AnswerResult> {
  return inTransaction(db, async (client) => {
    const found = await client.query<{ run_id: string }>(
      "SELECT run_id FROM approvals WHERE id = $1",
      [approvalId]
    )
    const runId = found.rows[0]?.run_id
    if (runId === undefined) return { kind: "not_found" }
    // The run lock first, as every writer of the run takes it first.
    const run = await lockRunIn(client, runId)
    if (isTerminalState(run.state)) return { kind: "run_ended", run }
    const locked = await client.query<ApprovalRow>(
      "SELECT * FROM approvals WHERE id = $1 FOR UPDATE",
      [approvalId]
    )
    const current = locked.rows[0]
    if (!current) return { kind: "not_found" }
    if (current.state !== "pending") {
      return { kind: "already_answered", approval: toApproval(current) }
    }
    if (run.state !== "waiting") return { kind: "not_waiting", run }
    const notes = (await readPendingNotesIn(client, runId)).map(
      (note) => note.text
    )
    if (answer.note !== null) notes.push(answer.note)
    const note = notes.length === 0 ? null : notes.join("\n\n")
    const { rows } = await client.query<ApprovalRow>(
      `UPDATE approvals SET state = $2, note = $3, answered_at = now()
       WHERE id = $1
       RETURNING *`,
      [approvalId, answer.state, note]
    )
    const row = rows[0]
    if (!row) throw new Error("The update of the approval returned no row.")
    const [event] = await appendServiceEventsIn(client, runId, [
      { type: "approval.update", id: approvalId, state: answer.state, note },
    ])
    if (event === undefined)
      throw new Error("The answer event was not written.")
    const left = await client.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM approvals WHERE run_id = $1 AND state = 'pending'",
      [runId]
    )
    return {
      kind: "answered",
      approval: toApproval(row),
      run,
      event,
      pendingLeft: left.rows[0]?.count ?? 0,
    }
  })
}

// Marks the approvals of a run that ends: an approved call that the model
// did not make again is not used, and an approval with no answer is
// cancelled. An approved budget is not a call, so it keeps its answer.
async function endApprovalsIn(
  client: PoolClient,
  runId: string
): Promise<StoredEvent[]> {
  const { rows } = await client.query<ApprovalRow>(
    `WITH ended AS (
       UPDATE approvals SET
         state = CASE WHEN state = 'pending' THEN 'cancelled' ELSE 'not_used' END
       WHERE run_id = $1
         AND (state = 'pending'
              OR (state = 'approved' AND uses = 0 AND kind <> 'budget'))
       RETURNING *
     )
     SELECT * FROM ended ORDER BY wait, position`,
    [runId]
  )
  return appendServiceEventsIn(
    client,
    runId,
    rows.map(toApproval).map((approval) => ({
      type: "approval.update" as const,
      id: approval.id,
      state: approval.state === "cancelled" ? "cancelled" : "not_used",
      note: approval.note,
    }))
  )
}

/**
 * Moves a run to its end and marks its open approvals, in one transaction.
 * The events of the marks are in the log before the run ends. The claim of a
 * ticket run moves in the same transaction (ticket loop spec 5.3), so a run
 * never ends with its claim left at `running`. `ticket` is the moved claim,
 * or null.
 */
export async function endRun(
  db: Db,
  runId: string,
  to: Extract<RunState, "succeeded" | "failed" | "cancelled">,
  detail: MoveDetail = {},
  /** Throws InvalidRunMoveError when the run is not in this state. */
  expectedFrom?: RunState,
  /** The `url` of the result of a run that succeeded, or null. */
  resultUrl: string | null = null
): Promise<{
  run: RunRecord
  events: StoredEvent[]
  ticket: TicketClaim | null
}> {
  const ended = await inTransaction(db, async (client) => {
    if (expectedFrom !== undefined) {
      const current = await lockRunIn(client, runId)
      if (current.state !== expectedFrom) {
        throw new InvalidRunMoveError(
          `The run is ${current.state}, not ${expectedFrom}.`
        )
      }
    }
    const run = await moveRunIn(client, runId, to, detail)
    const events = await endApprovalsIn(client, runId)
    const ticket = await settleTicketClaimIn(client, run, resultUrl)
    return { run, events, ticket }
  })
  return ended
}

/**
 * Moves a waiting run to running for its resume, when the owner answered
 * every approval of the run. Null when the run is not waiting, or still
 * waits for an answer, or has no approval: then there is nothing to resume.
 */
export async function claimResume(
  db: Db,
  runId: string
): Promise<RunRecord | null> {
  return inTransaction(db, async (client) => {
    const run = await lockRunIn(client, runId)
    if (run.state !== "waiting") return null
    const { rows } = await client.query<{ pending: number; total: number }>(
      `SELECT COUNT(*) FILTER (WHERE state = 'pending')::int AS pending,
              COUNT(*)::int AS total
       FROM approvals WHERE run_id = $1`,
      [runId]
    )
    const counts = rows[0]
    if (counts === undefined || counts.total === 0 || counts.pending > 0) {
      return null
    }
    return moveRunIn(client, runId, "running")
  })
}

/** The waiting runs whose approvals all have an answer, in creation order. */
export async function listResumableRuns(db: Db): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `SELECT r.id FROM runs r
     WHERE r.state = 'waiting'
       AND EXISTS (SELECT 1 FROM approvals a WHERE a.run_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM approvals a
                       WHERE a.run_id = r.id AND a.state = 'pending')
     ORDER BY r.created_at`
  )
  return rows.map((row) => row.id)
}

/**
 * The pending approvals that the service answers by itself, of the runs
 * that wait, in the order of their times.
 */
export async function listTimedApprovals(db: Db): Promise<ApprovalRecord[]> {
  const rows = await db.query<ApprovalRow>(
    `SELECT a.* FROM approvals a JOIN runs r ON r.id = a.run_id
     WHERE a.state = 'pending' AND a.resume_at IS NOT NULL
       AND r.state = 'waiting'
     ORDER BY a.resume_at, a.created_at`
  )
  return rows.map(toApproval)
}
