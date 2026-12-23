// The mailbox store of the hub (hub copy spec 5.8). A command for a runner
// waits in `mailbox_commands` until the runner takes it. The rows move only
// by `moveMailbox` of chat/protocol/mailbox.ts: each event loads the rows of
// its runner with a row lock, runs the pure function, and writes each change
// in the same transaction. An accepted command and one that its sender took
// back leave the table, as they leave the mailbox.

import {
  type Command,
  MAILBOX_REFUSAL,
  type Mailbox,
  type MailboxChange,
  type MailboxCommand,
  type MailboxEvent,
  moveMailbox,
  type Refusal,
} from "@jrnxf/agents/chat/protocol"
import { and, asc, count, eq, inArray, or, type SQL } from "drizzle-orm"

import { run, type Db, type Orm } from "./pool"
import { inTransaction, ormOf } from "./runs"
import { mailboxCommands } from "./schema"

/** What an event did to the mailbox. */
export type MailboxResult =
  | { kind: "moved"; changes: readonly MailboxChange[] }
  | { kind: "refused"; reason: Refusal }

type MailboxRow = typeof mailboxCommands.$inferSelect

/**
 * Moves the mailbox for one event, in one transaction. `device` is the id of
 * the device that sent a stored command (sign-in spec).
 */
export async function moveMailboxRows(
  db: Db,
  event: MailboxEvent,
  options: { device?: string } = {},
): Promise<MailboxResult> {
  return inTransaction(db, async (client) => {
    const tx = ormOf(client)
    const id = commandOf(event)
    const runner =
      event.type === "store" || event.type === "drop"
        ? event.runner
        : await runnerOf(tx, id)
    const where = [
      ...(runner === null ? [] : [eq(mailboxCommands.runnerId, runner)]),
      ...(id === null ? [] : [eq(mailboxCommands.id, id)]),
    ]
    const rows = where.length === 0 ? [] : await lockRows(tx, or(...where))
    const move = moveMailbox(rows.map(heldOf), event)
    if (move.kind === "refused") return move
    for (const change of move.changes) {
      const done = await write(tx, event, change, move.mailbox, options.device)
      if (!done) {
        return {
          kind: "refused",
          reason: {
            code: MAILBOX_REFUSAL.stored,
            message: "The mailbox holds this command already.",
          },
        }
      }
    }
    return { kind: "moved", changes: move.changes }
  })
}

/** The commands of a runner in the mailbox, in the order in which they came. */
export async function readMailbox(db: Db, runner: string): Promise<Mailbox> {
  const rows = await run(
    db.orm
      .select()
      .from(mailboxCommands)
      .where(eq(mailboxCommands.runnerId, runner))
      .orderBy(asc(mailboxCommands.position)),
  )
  return rows.map(heldOf)
}

/**
 * The commands of one thread in the mailbox of its runner, in the order in
 * which they came: waiting, sent and refused (hub copy spec 5.6). A command
 * moves with the thread when the thread changes its runner, so the read
 * takes the index of the runner.
 */
export async function readThreadMailbox(
  db: Db,
  runner: string,
  thread: string,
): Promise<Mailbox> {
  const rows = await run(
    db.orm
      .select()
      .from(mailboxCommands)
      .where(
        and(
          eq(mailboxCommands.runnerId, runner),
          eq(mailboxCommands.threadId, thread),
        ),
      )
      .orderBy(asc(mailboxCommands.position)),
  )
  return rows.map(heldOf)
}

/**
 * How many commands wait for each thread of `threads`, by thread. A thread
 * with none is not in the map. `threads` pairs each thread with its runner.
 */
export async function countWaiting(
  db: Db,
  threads: readonly { thread: string; runner: string }[],
): Promise<Map<string, number>> {
  if (threads.length === 0) return new Map()
  const runners = [...new Set(threads.map((item) => item.runner))]
  const rows = await run(
    db.orm
      .select({ thread: mailboxCommands.threadId, count: count() })
      .from(mailboxCommands)
      .where(
        and(
          inArray(mailboxCommands.runnerId, runners),
          inArray(
            mailboxCommands.threadId,
            threads.map((item) => item.thread),
          ),
          eq(mailboxCommands.state, "waiting"),
        ),
      )
      .groupBy(mailboxCommands.threadId),
  )
  return new Map(rows.map((row) => [row.thread, Number(row.count)]))
}

// Writes one change. False when a stored command lost a race with another
// store of the same id.
async function write(
  tx: Orm,
  event: MailboxEvent,
  change: MailboxChange,
  mailbox: Mailbox,
  device: string | undefined,
): Promise<boolean> {
  const where = eq(mailboxCommands.id, change.command)
  switch (change.state) {
    case "waiting": {
      if (event.type !== "store") {
        await run(
          tx
            .update(mailboxCommands)
            .set({ state: "waiting", sentAt: null })
            .where(where),
        )
        return true
      }
      const inserted = await run(
        tx
          .insert(mailboxCommands)
          .values({
            id: event.command.id,
            threadId: event.command.thread,
            runnerId: event.runner,
            command: event.command,
            state: "waiting",
            at: event.at,
            deviceId: device ?? null,
          })
          .onConflictDoNothing()
          .returning({ id: mailboxCommands.id }),
      )
      return inserted.length > 0
    }
    case "sent":
      await run(
        tx
          .update(mailboxCommands)
          .set({ state: "sent", sentAt: new Date() })
          .where(where),
      )
      return true
    case "refused": {
      const held = mailbox.find((h) => h.command.id === change.command)
      if (held?.state !== "refused") return true
      await run(
        tx
          .update(mailboxCommands)
          .set({ state: "refused", reason: held.reason })
          .where(where),
      )
      return true
    }
    case "accepted":
    case "taken_back":
      await run(tx.delete(mailboxCommands).where(where))
      return true
  }
}

function commandOf(event: MailboxEvent): string | null {
  switch (event.type) {
    case "store":
      return event.command.id
    case "send":
    case "take_back":
      return event.command
    case "receipt":
      return event.receipt.command
    case "drop":
      return null
  }
}

async function runnerOf(tx: Orm, id: string | null): Promise<string | null> {
  if (id === null) return null
  const [row] = await run(
    tx
      .select({ runnerId: mailboxCommands.runnerId })
      .from(mailboxCommands)
      .where(eq(mailboxCommands.id, id)),
  )
  return row?.runnerId ?? null
}

async function lockRows(
  tx: Orm,
  where: SQL | undefined,
): Promise<MailboxRow[]> {
  return run(
    tx
      .select()
      .from(mailboxCommands)
      .where(where)
      .orderBy(asc(mailboxCommands.position))
      .for("update"),
  )
}

function heldOf(row: MailboxRow): MailboxCommand {
  const held = {
    command: row.command as Command,
    runner: row.runnerId,
    at: row.at,
  }
  switch (row.state) {
    case "sent":
      return { ...held, state: "sent" }
    case "refused":
      return { ...held, state: "refused", reason: row.reason as Refusal }
    default:
      return { ...held, state: "waiting" }
  }
}
