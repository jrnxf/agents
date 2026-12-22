// The copy store of the hub (hub copy spec 5.5 and 5.6). The hub keeps a
// copy of each thread of each runner, one row for each entry. It moves the
// copy only by the pure rules of chat/protocol/copy.ts, so it follows the log
// of the runner and never leads it (protocol rule 4). Each frame that changes
// a copy is one transaction, with a row lock on the copy: a write that fails
// half way leaves the copy as it was.
//
// 0082_thread_copies.sql has the tables. The gap fields wait for
// `summaryFacts` (protocol spec 5.17, its issue 10): until then the hub
// leaves them out, which means that the source does not say.

import {
  COPY_REFUSAL,
  type Entry,
  followEntries,
  followIndex,
  type HubFrame,
  type IndexThread,
  lastSeq,
  type LineEntries,
  type LineState,
  type Log,
  type Refusal,
} from "@jrnxf/agents/chat/protocol"
import { and, asc, eq, gte, isNotNull, lt, sql } from "drizzle-orm"

import { run, type Db, type Orm } from "./pool"
import { inTransaction, ormOf } from "./runs"
import { threadCopies, threadEntries, threadSeen } from "./schema"

/** How long the row of a gone thread stays, so a list cursor can give `thread.gone`. */
export const GONE_KEEP_MS = 30 * 24 * 60 * 60 * 1000

/**
 * What a frame did to a copy.
 * - followed: the copy took the frame. `reply` holds the frames to send down
 *   the line. `dropped` says that the hub dropped the copy that it held and
 *   takes the log from 1.
 * - refused: the copy stays as it was. The hub logs the reason once.
 */
export type CopyResult =
  | {
      kind: "followed"
      reply: readonly HubFrame[]
      added: number
      dropped: boolean
    }
  | { kind: "refused"; reason: Refusal }

/**
 * What a `state` or a `gone` frame did to a copy. A `state` with a lower
 * `seq` than the one held is old, and the hub drops it.
 */
export type CopyWrite =
  | { kind: "stored" }
  | { kind: "old" }
  | { kind: "refused"; reason: Refusal }

type CopyRow = typeof threadCopies.$inferSelect

const notOwner: Refusal = {
  code: COPY_REFUSAL.notOwner,
  message: "The runner of this line does not own the thread.",
}

const nextChange = sql`nextval('thread_copy_changes')`

/**
 * Follows an `index` item of the line of `runner`. A thread that the hub
 * does not know gets a copy with no entry, owned by the runner of its
 * summary. A log with another id, or one shorter than the copy, drops the
 * copy.
 */
export async function copyIndex(
  db: Db,
  runner: string,
  item: IndexThread,
): Promise<CopyResult> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const row = await lockCopy(tx, item.thread)
    const owner = row?.runnerId ?? item.summary.runner
    const live = row !== null && row.goneAt === null ? row : null
    const view = live === null ? null : await viewOf(tx, live, live.seq)
    const move = followIndex(view, item, { runner, owner })
    if (move.kind === "refused") return move
    const result = followedOf(move.reply, 0, move.dropped)
    if (row === null) {
      await run(
        tx
          .insert(threadCopies)
          .values({
            threadId: item.thread,
            runnerId: runner,
            logId: item.log,
            summary: item.summary,
          })
          .onConflictDoNothing(),
      )
      return result
    }
    const reset = move.dropped || live === null
    if (!reset && Bun.deepEquals(row.summary, item.summary)) return result
    if (reset) await deleteEntries(tx, item.thread)
    await run(
      tx
        .update(threadCopies)
        .set({
          summary: item.summary,
          change: nextChange,
          ...(reset
            ? {
                logId: item.log,
                seq: 0,
                state: null,
                stateSeq: 0,
                goneAt: null,
              }
            : {}),
        })
        .where(eq(threadCopies.threadId, item.thread)),
    )
    return result
  })
}

/**
 * Follows an `entries` frame of the line of `runner`, in one transaction:
 * insert the entries, set `seq`, bump `change`. Then the hub sends the
 * reply. A frame for a thread with no copy, or a gone one, is refused: the
 * runner sends entries only after an `index`.
 */
export async function copyEntries(
  db: Db,
  runner: string,
  frame: LineEntries,
): Promise<CopyResult> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const row = await lockCopy(tx, frame.thread)
    const live = row !== null && row.goneAt === null ? row : null
    const from = frame.entries[0]?.seq ?? live?.seq ?? 0
    const view = live === null ? null : await viewOf(tx, live, from)
    const move = followEntries(view, frame, {
      runner,
      owner: live?.runnerId ?? null,
    })
    if (move.kind === "refused") return move
    const result = followedOf(move.reply, move.added.length, move.dropped)
    if (live === null || move.copy === null) return result
    if (!move.dropped && move.added.length === 0) return result
    if (move.dropped) await deleteEntries(tx, frame.thread)
    if (move.added.length > 0) {
      await run(
        tx
          .insert(threadEntries)
          .values(move.added.map((entry) => entryRow(frame.thread, entry))),
      )
    }
    await run(
      tx
        .update(threadCopies)
        .set({
          logId: move.copy.id,
          seq: lastSeq(move.copy),
          change: nextChange,
          // The `seq` of a state belongs to the log that the hub dropped.
          ...(move.dropped ? { state: null, stateSeq: 0 } : {}),
        })
        .where(eq(threadCopies.threadId, frame.thread)),
    )
    return result
  })
}

/**
 * Stores a `state` frame of the line of `runner`. It replaces the state
 * held, unless its `seq` is lower than the `seq` of that state.
 */
export async function copyState(
  db: Db,
  runner: string,
  frame: LineState,
): Promise<CopyWrite> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const row = await lockCopy(tx, frame.thread)
    if (row === null || row.goneAt !== null || row.runnerId !== runner) {
      return { kind: "refused", reason: notOwner }
    }
    if (frame.seq < row.stateSeq) return { kind: "old" }
    if (frame.seq === row.stateSeq && Bun.deepEquals(row.state, frame.state)) {
      return { kind: "stored" }
    }
    await run(
      tx
        .update(threadCopies)
        .set({ state: frame.state, stateSeq: frame.seq, change: nextChange })
        .where(eq(threadCopies.threadId, frame.thread)),
    )
    return { kind: "stored" }
  })
}

/**
 * Follows a `gone` frame of the line of `runner`: the owner deleted the
 * thread. The hub deletes its entries and keeps its row for
 * `GONE_KEEP_MS`, so a list cursor can still give `thread.gone`. The same
 * write removes each row that is gone for longer.
 */
export async function copyGone(
  db: Db,
  runner: string,
  thread: string,
  now: Date = new Date(),
): Promise<CopyWrite> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const row = await lockCopy(tx, thread)
    if (row === null || row.runnerId !== runner) {
      return { kind: "refused", reason: notOwner }
    }
    if (row.goneAt === null) {
      await deleteEntries(tx, thread)
      await run(
        tx
          .update(threadCopies)
          .set({
            seq: 0,
            state: null,
            stateSeq: 0,
            gaps: null,
            goneAt: now,
            change: nextChange,
          })
          .where(eq(threadCopies.threadId, thread)),
      )
    }
    await run(
      tx
        .delete(threadCopies)
        .where(
          and(
            isNotNull(threadCopies.goneAt),
            lt(threadCopies.goneAt, new Date(now.getTime() - GONE_KEEP_MS)),
          ),
        ),
    )
    return { kind: "stored" }
  })
}

/** The copy of a thread with each of its entries, or null when the hub holds none. */
export async function readCopy(db: Db, thread: string): Promise<Log | null> {
  const [row] = await run(
    db.orm
      .select({ logId: threadCopies.logId, goneAt: threadCopies.goneAt })
      .from(threadCopies)
      .where(eq(threadCopies.threadId, thread)),
  )
  if (row === undefined || row.goneAt !== null) return null
  const rows = await run(
    db.orm
      .select()
      .from(threadEntries)
      .where(eq(threadEntries.threadId, thread))
      .orderBy(asc(threadEntries.seq)),
  )
  return { id: row.logId, entries: rows.map(entryOf) }
}

/**
 * Raises the seen mark of the hub for a thread to `seq`. The larger mark
 * wins. A mark that grows bumps `change`, so the list stream sends the
 * summary again (protocol spec 5.16). Gives the mark that the hub holds
 * after, or null when the hub holds no copy of the thread.
 */
export async function raiseSeen(
  db: Db,
  thread: string,
  seq: number,
): Promise<number | null> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const row = await lockCopy(tx, thread)
    if (row === null || row.goneAt !== null) return null
    const [raised] = await run(
      tx
        .insert(threadSeen)
        .values({ threadId: thread, seq })
        .onConflictDoUpdate({
          target: threadSeen.threadId,
          set: { seq },
          setWhere: lt(threadSeen.seq, seq),
        })
        .returning({ seq: threadSeen.seq }),
    )
    if (raised === undefined) {
      const [held] = await run(
        tx
          .select({ seq: threadSeen.seq })
          .from(threadSeen)
          .where(eq(threadSeen.threadId, thread)),
      )
      return held?.seq ?? null
    }
    await run(
      tx
        .update(threadCopies)
        .set({ change: nextChange })
        .where(eq(threadCopies.threadId, thread)),
    )
    return raised.seq
  })
}

async function lockCopy(tx: Orm, thread: string): Promise<CopyRow | null> {
  const [row] = await run(
    tx
      .select()
      .from(threadCopies)
      .where(eq(threadCopies.threadId, thread))
      .for("update"),
  )
  return row ?? null
}

// The pure rules read the last entry of a copy (`lastSeq`) and the entries
// that a batch repeats, at the index `seq - 1`. A copy can hold many
// entries, so the view loads only the entries from `from` on, and the last
// one. The other places of the array are holes, which the rules never read.
async function viewOf(tx: Orm, row: CopyRow, from: number): Promise<Log> {
  const entries: Entry[] = []
  if (row.seq === 0) return { id: row.logId, entries }
  const rows = await run(
    tx
      .select()
      .from(threadEntries)
      .where(
        and(
          eq(threadEntries.threadId, row.threadId),
          gte(threadEntries.seq, Math.min(Math.max(from, 1), row.seq)),
        ),
      ),
  )
  entries.length = row.seq
  for (const entry of rows) entries[entry.seq - 1] = entryOf(entry)
  return { id: row.logId, entries }
}

async function deleteEntries(tx: Orm, thread: string): Promise<void> {
  await run(tx.delete(threadEntries).where(eq(threadEntries.threadId, thread)))
}

function followedOf(
  reply: readonly HubFrame[],
  added: number,
  dropped: boolean,
): CopyResult {
  return { kind: "followed", reply, added, dropped }
}

function entryRow(
  thread: string,
  entry: Entry,
): typeof threadEntries.$inferInsert {
  const { seq, at, turn, event, ...extra } = entry
  return {
    threadId: thread,
    seq,
    at,
    turn: turn ?? null,
    type: event.type,
    event,
    extra: Object.keys(extra).length > 0 ? extra : null,
  }
}

function entryOf(row: typeof threadEntries.$inferSelect): Entry {
  return {
    ...(row.extra as Record<string, unknown> | null),
    seq: row.seq,
    at: row.at,
    ...(row.turn === null ? {} : { turn: row.turn }),
    event: row.event as Entry["event"],
  }
}
