// The rows that the line of a runner writes beside the copy (hub copy spec
// 5.5): one `hub_runners` row for each runner that ever opened a line, and
// the read of the seen marks that the hub sends after an `index`.

import {
  type LineMachine,
  REFUSAL,
  type Refusal,
} from "@jrnxf/tiller/chat/protocol"
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import {
  accessCredentials,
  hubRunners,
  mailboxCommands,
  threadCopies,
  threadSeen,
} from "./schema"

/** The refusal of a command to a thread of a removed runner (spec 5.9). */
export const RUNNER_REMOVED: Refusal = {
  code: REFUSAL.runnerRemoved,
  message: "The Mac was removed from the hub.",
}

/**
 * Writes the row of a runner whose line the hub welcomed: its name and the
 * version of the line, opened and heard now. A runner that opened a line
 * before keeps its row and its last `machine` frame. A line of a runner that
 * paired again clears its removal mark, and its copy goes on from its `seq`
 * (spec 5.9). The mark stays while the runner has no credential: a removal
 * that commits after the check of the line and before this write keeps it.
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
          removedAt: sql`case when exists (${db.orm
            .select({ id: accessCredentials.id })
            .from(accessCredentials)
            .where(
              and(
                eq(accessCredentials.runnerId, runner.id),
                eq(accessCredentials.kind, "runner"),
              ),
            )}) then null else ${hubRunners.removedAt} end`,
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
 * that the stores of its mailbox run in line (hub copy spec 5.8). Gives
 * `RUNNER_REMOVED` for a runner that the owner removed: a removal waits for
 * this lock, so a store that checked the runner before a removal cannot
 * leave a command that waits for good (spec 5.9).
 */
export async function lockRunner(
  tx: Db["orm"],
  runner: string,
): Promise<Refusal | null> {
  const [row] = await run(
    tx
      .select({ removedAt: hubRunners.removedAt })
      .from(hubRunners)
      .where(eq(hubRunners.id, runner))
      .for("no key update"),
  )
  return row === undefined || row.removedAt === null ? null : RUNNER_REMOVED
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

/** A runner row for `GET /v1/runners` (hub copy spec 5.12). */
export type HubRunnerRow = {
  id: string
  name: string
  version: number
  heardAt: Date
  machine: unknown
  /** Marked removed, with no credential: it has not paired again. */
  removed: boolean
  /** Its copies that are not gone. */
  threads: number
  /** Its commands that wait in the mailbox. */
  waiting: number
}

/** Each runner that ever opened a line, with its counts, by name. */
export async function readHubRunners(db: Db): Promise<HubRunnerRow[]> {
  const runners = await run(
    db.orm.select().from(hubRunners).orderBy(asc(hubRunners.name)),
  )
  const copies = await run(
    db.orm
      .select({ runner: threadCopies.runnerId, count: count() })
      .from(threadCopies)
      .where(isNull(threadCopies.goneAt))
      .groupBy(threadCopies.runnerId),
  )
  const waiting = await run(
    db.orm
      .select({ runner: mailboxCommands.runnerId, count: count() })
      .from(mailboxCommands)
      .where(eq(mailboxCommands.state, "waiting"))
      .groupBy(mailboxCommands.runnerId),
  )
  const paired = await run(
    db.orm
      .select({ runner: accessCredentials.runnerId })
      .from(accessCredentials)
      .where(eq(accessCredentials.kind, "runner")),
  )
  const copyCount = new Map(copies.map((row) => [row.runner, row.count]))
  const waitCount = new Map(waiting.map((row) => [row.runner, row.count]))
  const withCredential = new Set(paired.map((row) => row.runner))
  return runners.map((row) => ({
    id: row.id,
    name: row.name,
    version: row.version,
    heardAt: row.heardAt,
    machine: row.machine,
    removed: row.removedAt !== null && !withCredential.has(row.id),
    threads: Number(copyCount.get(row.id) ?? 0),
    waiting: Number(waitCount.get(row.id) ?? 0),
  }))
}
