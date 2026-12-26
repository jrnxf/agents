// The rows that the line of a runner writes beside the copy (hub copy spec
// 5.5): one `hub_runners` row for each runner that ever opened a line, and
// the read of the seen marks that the hub sends after an `index`.

import { eq, inArray } from "drizzle-orm"

import { run, type Db } from "./pool"
import { hubRunners, threadSeen } from "./schema"

import type { LineMachine } from "@jrnxf/tiller/chat/protocol"

/**
 * Writes the row of a runner whose line the hub welcomed: its name and the
 * version of the line, opened and heard now. A runner that opened a line
 * before keeps its row, its last `machine` frame and its removal mark.
 */
export async function openRunner(
  db: Db,
  runner: { id: string; name: string; version: number },
  at: Date,
): Promise<void> {
  await run(
    db.orm
      .insert(hubRunners)
      .values({ ...runner, openedAt: at, heardAt: at })
      .onConflictDoUpdate({
        target: hubRunners.id,
        set: {
          name: runner.name,
          version: runner.version,
          openedAt: at,
          heardAt: at,
        },
      }),
  )
}

/** Writes the time of the last frame of a runner. */
export async function heardRunner(
  db: Db,
  runner: string,
  at: Date,
): Promise<void> {
  await run(
    db.orm
      .update(hubRunners)
      .set({ heardAt: at })
      .where(eq(hubRunners.id, runner)),
  )
}

/** Keeps the last `machine` frame of a runner, for Machines (spec 5.12). */
export async function storeMachine(
  db: Db,
  runner: string,
  machine: LineMachine,
  at: Date,
): Promise<void> {
  await run(
    db.orm
      .update(hubRunners)
      .set({ machine, heardAt: at })
      .where(eq(hubRunners.id, runner)),
  )
}

/**
 * The removal mark of a runner that opened a line, or null for a runner
 * that never did (hub copy spec 5.9).
 */
export async function readRunnerRemoval(
  db: Db,
  runner: string,
): Promise<{ removedAt: Date | null } | null> {
  const [row] = await run(
    db.orm
      .select({ removedAt: hubRunners.removedAt })
      .from(hubRunners)
      .where(eq(hubRunners.id, runner)),
  )
  return row ?? null
}

/**
 * Locks the row of a runner until the end of the transaction of `tx`, so
 * that the stores of its mailbox run in line (hub copy spec 5.8).
 */
export async function lockRunner(tx: Db["orm"], runner: string): Promise<void> {
  await run(
    tx
      .select({ id: hubRunners.id })
      .from(hubRunners)
      .where(eq(hubRunners.id, runner))
      .for("no key update"),
  )
}

/** The seen mark of the hub for each of these threads that has one. */
export async function readSeenMarks(
  db: Db,
  threads: readonly string[],
): Promise<Map<string, number>> {
  if (threads.length === 0) return new Map()
  const rows = await run(
    db.orm
      .select({ thread: threadSeen.threadId, seq: threadSeen.seq })
      .from(threadSeen)
      .where(inArray(threadSeen.threadId, [...threads])),
  )
  return new Map(rows.map((row) => [row.thread, row.seq]))
}
