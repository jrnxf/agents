// The queries of the workspace table (M4 6.6, 9). The rows say what is left of
// the workspace of each run. The Sandbox interface holds the container and the
// volume themselves.

import { and, eq, inArray, lte, ne, sql } from "drizzle-orm"

import type { RunState } from "../runs/lifecycle"
import { run, type Db } from "./pool"
import { runs, workspaces } from "./schema"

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

type WorkspaceRow = typeof workspaces.$inferSelect

function toWorkspace(row: WorkspaceRow): RunWorkspace {
  return {
    runId: row.runId,
    state: row.state as WorkspaceState,
    volume: row.volume,
    baseCommit: row.baseCommit,
    branch: row.branch,
    keepUntil: row.keepUntil,
    copyPending: row.copyPending,
    sessionId: row.sessionId,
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
  const rows = await run(
    db.orm
      .insert(workspaces)
      .values({
        runId: workspace.runId,
        volume: workspace.volume,
        branch: workspace.branch,
        baseCommit: workspace.baseCommit ?? null,
        copyPending: workspace.copyPending ?? false,
        sessionId: workspace.sessionId ?? null,
      })
      .returning()
  )
  return toWorkspace(rows[0] as WorkspaceRow)
}

export async function getWorkspace(
  db: Db,
  runId: string
): Promise<RunWorkspace | null> {
  const rows = await run(
    db.orm.select().from(workspaces).where(eq(workspaces.runId, runId))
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
  const rows = await run(
    db.orm
      .select()
      .from(workspaces)
      .where(sql`${workspaces.runId} = ANY(${sql.param([...runIds])}::uuid[])`)
  )
  return new Map(rows.map((row) => [row.runId, toWorkspace(row)]))
}

/** Stores the commit that the service clones for a run. */
export async function setBaseCommit(
  db: Db,
  runId: string,
  baseCommit: string
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ baseCommit })
      .where(eq(workspaces.runId, runId))
  )
}

/** Stores the session of `claude` in the volume of a run (M4 6.5). */
export async function setWorkspaceSession(
  db: Db,
  runId: string,
  sessionId: string
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ sessionId })
      .where(eq(workspaces.runId, runId))
  )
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
  await run(
    db.orm
      .update(workspaces)
      .set({ state: "kept", keepUntil })
      .where(and(eq(workspaces.runId, runId), ne(workspaces.state, "removed")))
  )
}

/** Records that the copy of the volume of a retry has ended. */
export async function markWorkspaceCopied(
  db: Db,
  runId: string
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ copyPending: false })
      .where(eq(workspaces.runId, runId))
  )
}

/** Records that the volume is gone. */
export async function markWorkspaceRemoved(
  db: Db,
  runId: string
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ state: "removed" })
      .where(eq(workspaces.runId, runId))
  )
}

/** The runs whose workspace is `live` and that have ended, with their end. */
export async function listEndedLiveWorkspaces(
  db: Db
): Promise<{ runId: string; state: "succeeded" | "failed" | "cancelled" }[]> {
  const rows = await run(
    db.orm
      .select({ runId: runs.id, state: runs.state })
      .from(workspaces)
      .innerJoin(runs, eq(runs.id, workspaces.runId))
      .where(
        and(
          eq(workspaces.state, "live"),
          inArray(runs.state, ["succeeded", "failed", "cancelled"])
        )
      )
  )
  return rows.map((row) => ({
    runId: row.runId,
    state: row.state as "succeeded" | "failed" | "cancelled",
  }))
}

/** True when any run ever had a workspace. */
export async function hasWorkspaces(db: Db): Promise<boolean> {
  const { rows } = await run(
    db.orm.execute<{ found: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM ${workspaces}) AS found`
    )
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
  const rows = await run(
    db.orm
      .select({
        id: runs.id,
        runState: runs.state,
        workspaceState: workspaces.state,
        keepUntil: workspaces.keepUntil,
      })
      .from(runs)
      .leftJoin(workspaces, eq(workspaces.runId, runs.id))
      .where(sql`${runs.id}::text = ANY(${sql.param([...runIds])}::text[])`)
  )
  return new Map(
    rows.map((row) => [
      row.id,
      {
        runState: row.runState as RunState,
        workspaceState: row.workspaceState as WorkspaceState | null,
        keepUntil: row.keepUntil,
      },
    ])
  )
}

/** The kept workspaces whose keep time has passed at `now`, oldest first. */
export async function listExpiredWorkspaces(
  db: Db,
  now: Date
): Promise<RunWorkspace[]> {
  const rows = await run(
    db.orm
      .select()
      .from(workspaces)
      .where(and(eq(workspaces.state, "kept"), lte(workspaces.keepUntil, now)))
      .orderBy(workspaces.keepUntil)
  )
  return rows.map(toWorkspace)
}
