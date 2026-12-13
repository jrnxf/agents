// The pauses of a pool whose credential the model API refused (credential
// health spec 4.2). 0066_credential_pauses.sql has the table. An open row
// (resumed_at null) means the pool is paused. Its unique partial index holds
// one open pause per pool, so two 401s at one time open one pause.

import { and, eq, exists, isNull, or } from "drizzle-orm"

import { run, type Db } from "./pool"
import { approvals, credentialPauses, runs } from "./schema"

import type { Pool } from "../define"

export type CredentialPause = {
  id: string
  pool: Pool
  pausedAt: Date
  /** The run whose 401 paused the pool, or null when it was deleted. */
  runId: string | null
  status: number
  errorType: string | null
  upstreamRequestId: string | null
  /** The last resume check, or null before the first. */
  checkedAt: Date | null
  /** The HTTP status of the last check, or "error" for no answer. */
  checkResult: string | null
}

export type NewCredentialPause = {
  pool: Pool
  runId: string | null
  status: number
  errorType: string | null
  upstreamRequestId: string | null
}

type Row = typeof credentialPauses.$inferSelect

function pauseOf(row: Row): CredentialPause {
  return {
    id: row.id,
    // The CHECK of the table holds pool to Pool.
    pool: row.pool as Pool,
    pausedAt: row.pausedAt,
    runId: row.runId,
    status: row.status,
    errorType: row.errorType,
    upstreamRequestId: row.upstreamRequestId,
    checkedAt: row.checkedAt,
    checkResult: row.checkResult,
  }
}

/**
 * Opens a pause of a pool. Returns the new pause, or null when the pool has
 * an open pause already.
 */
export async function openCredentialPause(
  db: Db,
  pause: NewCredentialPause,
): Promise<CredentialPause | null> {
  const [row] = await run(
    db.orm
      .insert(credentialPauses)
      .values(pause)
      .onConflictDoNothing()
      .returning(),
  )
  return row === undefined ? null : pauseOf(row)
}

/** The open pauses, at most one for each pool. */
export async function listOpenCredentialPauses(
  db: Db,
): Promise<CredentialPause[]> {
  const rows = await run(
    db.orm
      .select()
      .from(credentialPauses)
      .where(isNull(credentialPauses.resumedAt)),
  )
  return rows.map(pauseOf)
}

/**
 * Stores the result of a resume check on the open pause. Returns the pause,
 * or null when it is not open now.
 */
export async function storeCredentialCheck(
  db: Db,
  id: string,
  check: { at: Date; result: string },
): Promise<CredentialPause | null> {
  const [row] = await run(
    db.orm
      .update(credentialPauses)
      .set({ checkedAt: check.at, checkResult: check.result })
      .where(
        and(eq(credentialPauses.id, id), isNull(credentialPauses.resumedAt)),
      )
      .returning(),
  )
  return row === undefined ? null : pauseOf(row)
}

/**
 * Closes an open pause. Returns false when it was closed already, so two
 * resumes at one time send one notice.
 */
export async function closeCredentialPause(
  db: Db,
  id: string,
  close: { at: Date; by: "check" | "owner" },
): Promise<boolean> {
  const rows = await run(
    db.orm
      .update(credentialPauses)
      .set({ resumedAt: close.at, resumedBy: close.by })
      .where(
        and(eq(credentialPauses.id, id), isNull(credentialPauses.resumedAt)),
      )
      .returning({ id: credentialPauses.id }),
  )
  return rows.length > 0
}

/** The match key of the approval of a run that waits for its pool. */
export const CREDENTIAL_MATCH_KEY = "budget:credential"

/**
 * The open credential approvals of the waiting runs of a pool, oldest first.
 * The resume of the pool approves them.
 */
export async function listCredentialApprovalIds(
  db: Db,
  pool: Pool,
): Promise<string[]> {
  const rows = await run(
    db.orm
      .select({ id: approvals.id })
      .from(approvals)
      .innerJoin(runs, eq(runs.id, approvals.runId))
      .where(
        and(
          eq(approvals.state, "pending"),
          eq(approvals.matchKey, CREDENTIAL_MATCH_KEY),
          eq(runs.state, "waiting"),
          eq(runs.pool, pool),
        ),
      )
      .orderBy(approvals.createdAt),
  )
  return rows.map((row) => row.id)
}

/**
 * The runs that wait for a paused pool: its queued runs, and its waiting
 * runs with an open credential approval. `agents` is sorted.
 */
export async function countCredentialWaiting(
  db: Db,
  pool: Pool,
): Promise<{ runs: number; agents: string[] }> {
  const rows = await run(
    db.orm
      .select({ agentId: runs.agentId })
      .from(runs)
      .where(
        and(
          eq(runs.pool, pool),
          or(
            eq(runs.state, "queued"),
            and(
              eq(runs.state, "waiting"),
              exists(
                db.orm
                  .select({ id: approvals.id })
                  .from(approvals)
                  .where(
                    and(
                      eq(approvals.runId, runs.id),
                      eq(approvals.state, "pending"),
                      eq(approvals.matchKey, CREDENTIAL_MATCH_KEY),
                    ),
                  ),
              ),
            ),
          ),
        ),
      ),
  )
  return {
    runs: rows.length,
    agents: [...new Set(rows.map((row) => row.agentId))].toSorted(),
  }
}
