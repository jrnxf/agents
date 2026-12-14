// The stored state of the pull requests that runs name (migration 0053), and
// when each one merged or closed (migration 0068). The thread feed reads
// GitHub again when a state is old, and a sweep reads each one that is not
// final (run outcomes spec 5.1).

import { and, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { pullRequestStates, workspaces } from "./schema"

export type PullState = "open" | "closed" | "merged"

/** One read of a pull request. */
export type PullRead = {
  state: PullState
  mergedAt: Date | null
  closedAt: Date | null
}

export type StoredPullState = PullRead & {
  repository: string
  number: number
  checkedAt: Date
}

export type PullKey = { repository: string; number: number }

/** How long GitHub can reopen a closed pull request, for the sweep. */
export const REOPEN_DAYS = 7

function isPullState(value: string): value is PullState {
  return value === "open" || value === "closed" || value === "merged"
}

/** The stored states of these pull requests. One with none is left out. */
export async function readPullStates(
  db: Db,
  pulls: readonly PullKey[],
): Promise<StoredPullState[]> {
  if (pulls.length === 0) return []
  const rows = await run(
    db.orm
      .select()
      .from(pullRequestStates)
      .where(
        or(
          ...pulls.map((pull) =>
            and(
              eq(pullRequestStates.repository, pull.repository),
              eq(pullRequestStates.number, pull.number),
            ),
          ),
        ),
      ),
  )
  return rows.flatMap((row) =>
    isPullState(row.state) ? [{ ...row, state: row.state }] : [],
  )
}

/** Stores the states of one read. */
export async function writePullStates(
  db: Db,
  states: readonly (PullRead & PullKey)[],
  checkedAt: Date,
): Promise<void> {
  if (states.length === 0) return
  await run(
    db.orm
      .insert(pullRequestStates)
      .values(states.map((state) => ({ ...state, checkedAt })))
      .onConflictDoUpdate({
        target: [pullRequestStates.repository, pullRequestStates.number],
        set: {
          state: sql`excluded.state`,
          checkedAt: sql`excluded.checked_at`,
          mergedAt: sql`excluded.merged_at`,
          closedAt: sql`excluded.closed_at`,
        },
      }),
  )
}

/**
 * The pull requests that a workspace row names and that are not final
 * (run outcomes spec 5.1): no stored state, open, or closed in the last
 * `REOPEN_DAYS`. A merged one is final. A state stored before migration
 * 0068 has no time, so it is read once more to fill it.
 */
export async function listPullsToSweep(db: Db, now: Date): Promise<PullKey[]> {
  const reopenFrom = new Date(now.getTime() - REOPEN_DAYS * 86_400_000)
  const rows = await run(
    db.orm
      .selectDistinct({
        repository: workspaces.repository,
        number: workspaces.pullRequest,
      })
      .from(workspaces)
      .leftJoin(
        pullRequestStates,
        and(
          eq(pullRequestStates.repository, workspaces.repository),
          eq(pullRequestStates.number, workspaces.pullRequest),
        ),
      )
      .where(
        and(
          isNotNull(workspaces.repository),
          isNotNull(workspaces.pullRequest),
          or(
            isNull(pullRequestStates.state),
            eq(pullRequestStates.state, "open"),
            and(
              eq(pullRequestStates.state, "closed"),
              or(
                isNull(pullRequestStates.closedAt),
                gt(pullRequestStates.closedAt, reopenFrom),
              ),
            ),
            and(
              eq(pullRequestStates.state, "merged"),
              isNull(pullRequestStates.mergedAt),
            ),
          ),
        ),
      )
      .orderBy(workspaces.repository, workspaces.pullRequest),
  )
  return rows.flatMap(({ repository, number }) =>
    repository === null || number === null ? [] : [{ repository, number }],
  )
}
