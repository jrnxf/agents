// The queries of the workspace table (M4 6.6, 9). The rows say what is left of
// the workspace of each run. The Sandbox interface holds the container and the
// volume themselves.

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
}

type WorkspaceRow = {
  run_id: string
  state: WorkspaceState
  volume: string
  base_commit: string | null
  branch: string
  keep_until: Date | null
}

const columns = "run_id, state, volume, base_commit, branch, keep_until"

function toWorkspace(row: WorkspaceRow): RunWorkspace {
  return {
    runId: row.run_id,
    state: row.state,
    volume: row.volume,
    baseCommit: row.base_commit,
    branch: row.branch,
    keepUntil: row.keep_until,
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
  }
): Promise<RunWorkspace> {
  const rows = await db.query<WorkspaceRow>(
    `INSERT INTO workspaces (run_id, volume, branch, base_commit)
     VALUES ($1, $2, $3, $4)
     RETURNING ${columns}`,
    [
      workspace.runId,
      workspace.volume,
      workspace.branch,
      workspace.baseCommit ?? null,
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

/** Records that the volume is gone. */
export async function markWorkspaceRemoved(
  db: Db,
  runId: string
): Promise<void> {
  await db.query(`UPDATE workspaces SET state = 'removed' WHERE run_id = $1`, [
    runId,
  ])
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
