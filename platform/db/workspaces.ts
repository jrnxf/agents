// The queries of the workspace table (M4 6.6, 9). The rows say what is left of
// the workspace of each run. The Sandbox interface holds the container and the
// volume themselves.

import type { RunState } from "../runs/lifecycle"
import type { Db } from "./pool"

export type WorkspaceState = "live" | "kept" | "removed"

export type RunWorkspace = {
  runId: string
  state: WorkspaceState
  volume: string
  /** Null until the service knows the commit it clones. */
  baseCommit: string | null
  branch: string
  /** The time the sweeper may remove a kept volume. */
  keepUntil: Date | null
  /** True while the volume is a copy for a retry that has not ended. */
  copyPending: boolean
  /**
   * The session of `claude` in the volume (M4 6.5): the id of its last
   * system:init. Null before the first one.
   */
  sessionId: string | null
}

type WorkspaceRow = {
  run_id: string
  state: WorkspaceState
  volume: string
  base_commit: string | null
  branch: string
  keep_until: Date | null
  copy_pending: boolean
  session_id: string | null
}

const columns =
  "run_id, state, volume, base_commit, branch, keep_until, copy_pending, session_id"

function toWorkspace(row: WorkspaceRow): RunWorkspace {
  return {
    runId: row.run_id,
    state: row.state,
    volume: row.volume,
    baseCommit: row.base_commit,
    branch: row.branch,
    keepUntil: row.keep_until,
    copyPending: row.copy_pending,
    sessionId: row.session_id,
  }
}

/** The row of a new workspace, in the state `live`. */
export async function insertWorkspace(
  db: Db,
  workspace: {
    runId: string
    volume: string
    branch: string
    baseCommit?: string
    /** True when the volume will be a copy for a retry. */
    copyPending?: boolean
    /** The session in the copied volume of a retry. */
    sessionId?: string
  }
): Promise<RunWorkspace> {
  const rows = await db.query<WorkspaceRow>(
    `INSERT INTO workspaces
       (run_id, volume, branch, base_commit, copy_pending, session_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${columns}`,
    [
      workspace.runId,
      workspace.volume,
      workspace.branch,
      workspace.baseCommit ?? null,
      workspace.copyPending ?? false,
      workspace.sessionId ?? null,
    ]
  )
  return toWorkspace(rows[0] as WorkspaceRow)
}

export async function getWorkspace(
  db: Db,
  runId: string
): Promise<RunWorkspace | null> {
  const rows = await db.query<WorkspaceRow>(
    `SELECT ${columns} FROM workspaces WHERE run_id = $1`,
    [runId]
  )
  const row = rows[0]
  return row === undefined ? null : toWorkspace(row)
}

/** The rows of the runs that have a workspace, by run id. */
export async function getWorkspaces(
  db: Db,
  runIds: readonly string[]
): Promise<Map<string, RunWorkspace>> {
  if (runIds.length === 0) return new Map()
  const rows = await db.query<WorkspaceRow>(
    `SELECT ${columns} FROM workspaces WHERE run_id = ANY($1::uuid[])`,
    [runIds]
  )
  return new Map(rows.map((row) => [row.run_id, toWorkspace(row)]))
}

/** Stores the commit that the service clones for a run. */
export async function setBaseCommit(
  db: Db,
  runId: string,
  baseCommit: string
): Promise<void> {
  await db.query("UPDATE workspaces SET base_commit = $2 WHERE run_id = $1", [
    runId,
    baseCommit,
  ])
}

/** Stores the session of `claude` in the volume of a run (M4 6.5). */
export async function setWorkspaceSession(
  db: Db,
  runId: string,
  sessionId: string
): Promise<void> {
  await db.query("UPDATE workspaces SET session_id = $2 WHERE run_id = $1", [
    runId,
    sessionId,
  ])
}

/**
 * Keeps the volume of a run that failed or was cancelled. A removed volume
 * cannot come back, so its row does not change.
 */
export async function keepWorkspace(
  db: Db,
  runId: string,
  keepUntil: Date
): Promise<void> {
  await db.query(
    `UPDATE workspaces SET state = 'kept', keep_until = $2
     WHERE run_id = $1 AND state <> 'removed'`,
    [runId, keepUntil]
  )
}

/** Records that the copy of the volume of a retry has ended. */
export async function markWorkspaceCopied(
  db: Db,
  runId: string
): Promise<void> {
  await db.query(
    `UPDATE workspaces SET copy_pending = false WHERE run_id = $1`,
    [runId]
  )
}

/** Records that the volume is gone. */
export async function markWorkspaceRemoved(
  db: Db,
  runId: string
): Promise<void> {
  await db.query(`UPDATE workspaces SET state = 'removed' WHERE run_id = $1`, [
    runId,
  ])
}

/** The runs whose workspace is `live` and that have ended, with their end. */
export async function listEndedLiveWorkspaces(
  db: Db
): Promise<{ runId: string; state: "succeeded" | "failed" | "cancelled" }[]> {
  const rows = await db.query<{
    id: string
    state: "succeeded" | "failed" | "cancelled"
  }>(
    `SELECT runs.id, runs.state FROM workspaces
     JOIN runs ON runs.id = workspaces.run_id
     WHERE workspaces.state = 'live'
       AND runs.state IN ('succeeded', 'failed', 'cancelled')`
  )
  return rows.map((row) => ({ runId: row.id, state: row.state }))
}

/** True when any run ever had a workspace. */
export async function hasWorkspaces(db: Db): Promise<boolean> {
  const rows = await db.query<{ found: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM workspaces) AS found"
  )
  return rows[0]?.found === true
}

export type RunLeftover = {
  runState: RunState
  /** Null when the run has no workspace row. */
  workspaceState: WorkspaceState | null
  keepUntil: Date | null
}

/**
 * What the database says about each id that has a run row. An id that is no
 * run id of this database has no entry.
 */
export async function listRunLeftovers(
  db: Db,
  runIds: readonly string[]
): Promise<Map<string, RunLeftover>> {
  // The ids come from names of containers, so they compare as text.
  const rows = await db.query<{
    id: string
    run_state: RunState
    workspace_state: WorkspaceState | null
    keep_until: Date | null
  }>(
    `SELECT runs.id, runs.state AS run_state,
            workspaces.state AS workspace_state, workspaces.keep_until
     FROM runs
     LEFT JOIN workspaces ON workspaces.run_id = runs.id
     WHERE runs.id::text = ANY($1::text[])`,
    [runIds]
  )
  return new Map(
    rows.map((row) => [
      row.id,
      {
        runState: row.run_state,
        workspaceState: row.workspace_state,
        keepUntil: row.keep_until,
      },
    ])
  )
}

/** The kept workspaces whose keep time has passed at `now`, oldest first. */
export async function listExpiredWorkspaces(
  db: Db,
  now: Date
): Promise<RunWorkspace[]> {
  const rows = await db.query<WorkspaceRow>(
    `SELECT ${columns} FROM workspaces
     WHERE state = 'kept' AND keep_until <= $1
     ORDER BY keep_until`,
    [now]
  )
  return rows.map(toWorkspace)
}
