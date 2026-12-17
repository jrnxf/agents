// The queries of the workspace table (M4 6.6, 9). The rows say what is left of
// the workspace of each run. The Sandbox interface holds the container and the
// volume themselves.

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  sql,
} from "drizzle-orm"

import { run, type Db } from "./pool"
import { runs, workspaces } from "./schema"

import type { RunState } from "../runs/lifecycle"
import type { NetworkLevel } from "../sandbox/network"

export type WorkspaceState = "live" | "kept" | "removed"

/**
 * Why a kept volume went (interactive session 5.2): its keep time passed, the
 * disk was low, or a follow-up of its run passed its checkpoint.
 */
export type RemovedReason = "keep_time" | "disk" | "follow_up"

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
  /** The run that copies this volume now. No path removes a held volume. */
  heldBy: string | null
  /**
   * The repository of the chat (`owner/name`), from the open of its first
   * run. Null on a row from before migration 0043.
   */
  repository: string | null
  /** Null while the volume is there, and on a row that went before 0043. */
  removedReason: RemovedReason | null
  /**
   * The GitHub record of the chat (interactive session 5.8): the number of
   * its pull request, the commit on GitHub that the service last wrote, and
   * the imported commit of the mirror whose tree that head holds. Null until
   * pr.open of the chat writes them.
   */
  pullRequest: number | null
  branchHead: string | null
  pushedCommit: string | null
  /**
   * The network level of the last start of the sandbox (M4 6.15). Null on a
   * row from before migration 0051, and before the first start.
   */
  network: NetworkLevel | null
  /**
   * The highest size of the volume that the disk watch measured (M4 6.9),
   * in bytes. Null before the first measure (migration 0054).
   */
  peakDiskBytes: number | null
  /**
   * The last size of the volume that the disk watch measured, in bytes: the
   * size at most one minute before the run ended. Null before the first
   * measure (migration 0055).
   */
  endDiskBytes: number | null
  /**
   * The memory record of the sandbox (migration 0059), from the control
   * group of its container before the container stops or goes. Null before
   * the first read.
   */
  memory: WorkspaceMemory | null
  /**
   * The hash of the approved run profile that the run uses (run profile
   * spec 3.3). Null: the platform defaults, or a row from before 0079.
   */
  profileHash: string | null
}

/** What the record of a run keeps of the memory of its sandbox. */
export type WorkspaceMemory = {
  /** The highest memory of each life of the container. */
  peakBytes: number | null
  /** The memory limit of the container at the last read. */
  limitBytes: number | null
  /** The processes that the kernel killed for memory. */
  kills: number
}

type WorkspaceRow = typeof workspaces.$inferSelect

export function toWorkspace(row: WorkspaceRow): RunWorkspace {
  return {
    runId: row.runId,
    state: row.state as WorkspaceState,
    volume: row.volume,
    baseCommit: row.baseCommit,
    branch: row.branch,
    keepUntil: row.keepUntil,
    copyPending: row.copyPending,
    sessionId: row.sessionId,
    heldBy: row.heldBy,
    repository: row.repository,
    removedReason: row.removedReason as RemovedReason | null,
    pullRequest: row.pullRequest,
    branchHead: row.branchHead,
    pushedCommit: row.pushedCommit,
    network: row.network as NetworkLevel | null,
    peakDiskBytes: row.peakDiskBytes,
    endDiskBytes: row.endDiskBytes,
    memory:
      row.memoryKills === null
        ? null
        : {
            peakBytes: row.peakMemoryBytes,
            limitBytes: row.memoryLimitBytes,
            kills: row.memoryKills,
          },
    profileHash: row.profileHash,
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
    /** The repository of the chat. */
    repository?: string
    /** The GitHub record of the run that a copy continues or retries. */
    github?: Pick<RunWorkspace, "pullRequest" | "branchHead" | "pushedCommit">
    /** The network level of the first start (M4 6.15). */
    network?: NetworkLevel
    /** The approved run profile of the run. Null or absent: defaults. */
    profileHash?: string | null
  },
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
        repository: workspace.repository ?? null,
        pullRequest: workspace.github?.pullRequest ?? null,
        branchHead: workspace.github?.branchHead ?? null,
        pushedCommit: workspace.github?.pushedCommit ?? null,
        network: workspace.network ?? null,
        profileHash: workspace.profileHash ?? null,
      })
      .returning(),
  )
  return toWorkspace(rows[0] as WorkspaceRow)
}

/** Records the network level of a start of the sandbox of a run (M4 6.15). */
export async function setWorkspaceNetwork(
  db: Db,
  runId: string,
  network: NetworkLevel,
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ network })
      .where(eq(workspaces.runId, runId)),
  )
}

/**
 * Keeps a measure of the volume of a run (ticket loop spec 5.8): the last
 * measure always, and the highest one in the peak.
 */
export async function recordWorkspaceDisk(
  db: Db,
  runId: string,
  bytes: number,
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({
        endDiskBytes: bytes,
        peakDiskBytes: sql`greatest(${workspaces.peakDiskBytes}, ${bytes})`,
      })
      .where(eq(workspaces.runId, runId)),
  )
}

/**
 * Adds one read of the memory of the container of a run to its record: the
 * higher peak, the last limit, and the kills of this life of the container
 * on top of those of the lives before it. Call it once for each life, after
 * its container stopped or went, as a new life counts from zero.
 */
export async function recordWorkspaceMemory(
  db: Db,
  runId: string,
  read: {
    peakBytes: number | null
    limitBytes: number | null
    oomKills: number
  },
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({
        peakMemoryBytes:
          read.peakBytes === null
            ? workspaces.peakMemoryBytes
            : sql`greatest(${workspaces.peakMemoryBytes}, ${read.peakBytes})`,
        memoryLimitBytes: read.limitBytes ?? workspaces.memoryLimitBytes,
        memoryKills: sql`coalesce(${workspaces.memoryKills}, 0) + ${read.oomKills}`,
      })
      .where(eq(workspaces.runId, runId)),
  )
}

export async function getWorkspace(
  db: Db,
  runId: string,
): Promise<RunWorkspace | null> {
  const rows = await run(
    db.orm.select().from(workspaces).where(eq(workspaces.runId, runId)),
  )
  const row = rows[0]
  return row === undefined ? null : toWorkspace(row)
}

/** The rows of the runs that have a workspace, by run id. */
export async function getWorkspaces(
  db: Db,
  runIds: readonly string[],
): Promise<Map<string, RunWorkspace>> {
  if (runIds.length === 0) return new Map()
  const rows = await run(
    db.orm
      .select()
      .from(workspaces)
      .where(sql`${workspaces.runId} = ANY(${sql.param([...runIds])}::uuid[])`),
  )
  return new Map(rows.map((row) => [row.runId, toWorkspace(row)]))
}

/** A workspace row with a pull request, and the chat of its run. */
export type PullRequestRow = { workspace: RunWorkspace; chain: string }

/**
 * The rows whose pull request has `headSha` as the head that the service
 * last wrote, on `repository` in any case, newest run first. A follow-up
 * copies the GitHub record of the run it continues, so one chat can have
 * several rows with the same head.
 */
export async function listPullRequestHeads(
  db: Db,
  repository: string,
  headSha: string,
): Promise<PullRequestRow[]> {
  const rows = await run(
    db.orm
      .select({ workspace: workspaces, chain: runs.chain })
      .from(workspaces)
      .innerJoin(runs, eq(runs.id, workspaces.runId))
      .where(
        and(
          eq(workspaces.branchHead, headSha),
          isNotNull(workspaces.pullRequest),
          sql`lower(${workspaces.repository}) = ${repository.toLowerCase()}`,
        ),
      )
      .orderBy(desc(runs.createdAt), desc(runs.number)),
  )
  return rows.map((row) => ({
    workspace: toWorkspace(row.workspace),
    chain: row.chain,
  }))
}

/** Stores the commit that the service clones for a run. */
export async function setBaseCommit(
  db: Db,
  runId: string,
  baseCommit: string,
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ baseCommit })
      .where(eq(workspaces.runId, runId)),
  )
}

/**
 * Moves the chat of a run to a new branch on a new base commit, after its
 * pull request merged or closed (interactive session 5.8): the row of this
 * run forgets its GitHub record, so the next pr.open opens a new pull
 * request. The rows of earlier runs keep theirs. One statement, so the row
 * changes all at once. It changes nothing when the row is no longer on
 * `from`, and returns false then.
 */
export async function moveWorkspaceBranch(
  db: Db,
  runId: string,
  move: { from: string; branch: string; baseCommit: string },
): Promise<boolean> {
  const rows = await run(
    db.orm
      .update(workspaces)
      .set({
        branch: move.branch,
        baseCommit: move.baseCommit,
        pullRequest: null,
        branchHead: null,
        pushedCommit: null,
      })
      .where(and(eq(workspaces.runId, runId), eq(workspaces.branch, move.from)))
      .returning({ runId: workspaces.runId }),
  )
  return rows.length > 0
}

/** Stores the session of `claude` in the volume of a run (M4 6.5). */
export async function setWorkspaceSession(
  db: Db,
  runId: string,
  sessionId: string,
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ sessionId })
      .where(eq(workspaces.runId, runId)),
  )
}

/**
 * Keeps the volume of a run that failed or was cancelled. A removed volume
 * cannot come back, so its row does not change.
 */
export async function keepWorkspace(
  db: Db,
  runId: string,
  keepUntil: Date,
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ state: "kept", keepUntil })
      .where(and(eq(workspaces.runId, runId), ne(workspaces.state, "removed"))),
  )
}

/** Records that the copy of the volume of a retry has ended. */
export async function markWorkspaceCopied(
  db: Db,
  runId: string,
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ copyPending: false })
      .where(eq(workspaces.runId, runId)),
  )
}

/**
 * Marks the copy of a live workspace as not done, so the next open removes
 * the volume and copies the source again: the restart of a follow-up before
 * its checkpoint (interactive session 5.2).
 */
export async function markWorkspaceCopyPending(
  db: Db,
  runId: string,
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({ copyPending: true })
      .where(and(eq(workspaces.runId, runId), eq(workspaces.state, "live"))),
  )
}

/** Records that the volume is gone. */
export async function markWorkspaceRemoved(
  db: Db,
  runId: string,
  reason?: RemovedReason,
): Promise<void> {
  await run(
    db.orm
      .update(workspaces)
      .set({
        state: "removed",
        ...(reason === undefined ? {} : { removedReason: reason }),
        // A removed workspace never starts again, so it no longer keeps its
        // run profile (migration 0079).
        profileHash: null,
      })
      .where(eq(workspaces.runId, runId)),
  )
}

/**
 * Marks a kept volume `removed` before its removal, and returns true when this
 * call made the change. A held volume stays (interactive session 5.2). The
 * mark comes first, so a lease that a follow-up takes after the list of the
 * caller cannot lose its volume: the lease needs a `kept` row. A removal that
 * then fails leaves a `removed` row with a volume, and the pass over leftovers
 * of the sweeper removes it.
 */
export async function claimKeptRemoval(
  db: Db,
  runId: string,
  reason: RemovedReason,
  /** With a time, only a volume whose keep time ends by then. */
  expiredAt?: Date,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .update(workspaces)
      .set({ state: "removed", removedReason: reason, profileHash: null })
      .where(
        and(
          eq(workspaces.runId, runId),
          eq(workspaces.state, "kept"),
          isNull(workspaces.heldBy),
          ...(expiredAt === undefined
            ? []
            : [lte(workspaces.keepUntil, expiredAt)]),
        ),
      )
      .returning({ runId: workspaces.runId }),
  )
  return rows.length > 0
}

/** The runs whose workspace is `live` and that have ended, with their end. */
export async function listEndedLiveWorkspaces(
  db: Db,
): Promise<{ runId: string; state: "succeeded" | "failed" | "cancelled" }[]> {
  const rows = await run(
    db.orm
      .select({ runId: runs.id, state: runs.state })
      .from(workspaces)
      .innerJoin(runs, eq(runs.id, workspaces.runId))
      .where(
        and(
          eq(workspaces.state, "live"),
          inArray(runs.state, ["succeeded", "failed", "cancelled"]),
        ),
      ),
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
      sql`SELECT EXISTS (SELECT 1 FROM ${workspaces}) AS found`,
    ),
  )
  return rows[0]?.found === true
}

export type RunLeftover = {
  runState: RunState
  /** Null when the run has no workspace row. */
  workspaceState: WorkspaceState | null
  keepUntil: Date | null
  /** The run that copies the volume now, or null. */
  heldBy: string | null
}

/**
 * What the database says about each id that has a run row. An id that is no
 * run id of this database has no entry.
 */
export async function listRunLeftovers(
  db: Db,
  runIds: readonly string[],
): Promise<Map<string, RunLeftover>> {
  // The ids come from names of containers, so they compare as text.
  const rows = await run(
    db.orm
      .select({
        id: runs.id,
        runState: runs.state,
        workspaceState: workspaces.state,
        keepUntil: workspaces.keepUntil,
        heldBy: workspaces.heldBy,
      })
      .from(runs)
      .leftJoin(workspaces, eq(workspaces.runId, runs.id))
      .where(sql`${runs.id}::text = ANY(${sql.param([...runIds])}::text[])`),
  )
  return new Map(
    rows.map((row) => [
      row.id,
      {
        runState: row.runState as RunState,
        workspaceState: row.workspaceState as WorkspaceState | null,
        keepUntil: row.keepUntil,
        heldBy: row.heldBy,
      },
    ]),
  )
}

/**
 * The kept workspaces whose keep time has passed at `now`, oldest first. A
 * held workspace is not in the list.
 */
export async function listExpiredWorkspaces(
  db: Db,
  now: Date,
): Promise<RunWorkspace[]> {
  const rows = await run(
    db.orm
      .select()
      .from(workspaces)
      .where(
        and(
          eq(workspaces.state, "kept"),
          isNull(workspaces.heldBy),
          lte(workspaces.keepUntil, now),
        ),
      )
      .orderBy(workspaces.keepUntil),
  )
  return rows.map(toWorkspace)
}

/**
 * The kept workspaces that early removal at low disk may take, in its order
 * (interactive session 5.2): those of succeeded runs first, then those of
 * failed and cancelled runs, the oldest keep time first in each. A held
 * workspace is not in the list.
 */
export async function listRemovableWorkspaces(
  db: Db,
): Promise<{ runId: string; runState: RunState }[]> {
  const rows = await run(
    db.orm
      .select({ runId: workspaces.runId, runState: runs.state })
      .from(workspaces)
      .innerJoin(runs, eq(runs.id, workspaces.runId))
      .where(
        and(
          eq(workspaces.state, "kept"),
          isNull(workspaces.heldBy),
          inArray(runs.state, ["succeeded", "failed", "cancelled"]),
        ),
      )
      .orderBy(
        sql`${runs.state} <> 'succeeded'`,
        asc(workspaces.keepUntil),
        asc(workspaces.runId),
      ),
  )
  return rows.map((row) => ({
    runId: row.runId,
    runState: row.runState as RunState,
  }))
}
