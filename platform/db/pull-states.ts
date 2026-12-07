// The stored state of the pull requests that threads name (migration 0053).
// The thread feed reads GitHub again when a state is old, so this is a
// cache.

import { and, eq, or, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { pullRequestStates } from "./schema"

export type PullState = "open" | "closed" | "merged"

export type StoredPullState = {
  repository: string
  number: number
  state: PullState
  checkedAt: Date
}

function isPullState(value: string): value is PullState {
  return value === "open" || value === "closed" || value === "merged"
}

/** The stored states of these pull requests. One with none is left out. */
export async function readPullStates(
  db: Db,
  pulls: readonly { repository: string; number: number }[],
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
  states: readonly Omit<StoredPullState, "checkedAt">[],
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
        },
      }),
  )
}
