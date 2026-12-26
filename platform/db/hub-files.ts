// The rows of the files on the hub (hub copy spec 5.5 and 5.10, issue 10).
// The bytes are files in `hub-files/` of the data folder, and
// platform/hub/files.ts owns them. This file reads and writes only the rows:
// `hub_files`, the names of the entries in `thread_files`, and the commands
// of the mailbox that name a file.

import { namedFiles } from "@jrnxf/tiller/chat/protocol"
import { and, eq, exists, inArray, isNull, lt, not, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { hubFiles, mailboxCommands, threadCopies, threadFiles } from "./schema"

export type HubFileRow = typeof hubFiles.$inferSelect

/** The row of a file, or null when the hub holds none. */
export async function getHubFile(
  db: Db,
  sha256: string,
): Promise<HubFileRow | null> {
  const [row] = await run(
    db.orm.select().from(hubFiles).where(eq(hubFiles.sha256, sha256)),
  )
  return row ?? null
}

/**
 * Writes the row of a file whose bytes are in place, or moves the time of
 * the last put of a row that exists. Gives back the row.
 */
export async function putHubFileRow(
  db: Db,
  row: {
    sha256: string
    bytes: number
    mediaType: string
    name: string | null
  },
): Promise<HubFileRow> {
  const [written] = await run(
    db.orm
      .insert(hubFiles)
      .values(row)
      .onConflictDoUpdate({
        target: hubFiles.sha256,
        set: { lastPutAt: new Date() },
      })
      .returning(),
  )
  if (written === undefined) throw new Error("The insert gave no row.")
  return written
}

/** Moves the time of the last put of a file. False when it has no row. */
export async function touchHubFile(db: Db, sha256: string): Promise<boolean> {
  const rows = await run(
    db.orm
      .update(hubFiles)
      .set({ lastPutAt: new Date() })
      .where(eq(hubFiles.sha256, sha256))
      .returning({ sha256: hubFiles.sha256 }),
  )
  return rows.length > 0
}

/** True when an entry of a live copy of `runner` names the file. */
export async function runnerNamesFile(
  db: Db,
  runner: string,
  sha256: string,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .select({ sha256: threadFiles.sha256 })
      .from(threadFiles)
      .innerJoin(threadCopies, eq(threadCopies.threadId, threadFiles.threadId))
      .where(
        and(
          eq(threadFiles.sha256, sha256),
          eq(threadCopies.runnerId, runner),
          isNull(threadCopies.goneAt),
        ),
      )
      .limit(1),
  )
  return rows.length > 0
}

/**
 * The files that the entries of the live copies of `runner` name and that
 * the hub lacks, in the order of their ids: what the runner still has to
 * send (issue 18). A thread that the hub copied before the file sender, or a
 * batch whose `ack` the line lost, leaves such files.
 */
export async function missingRunnerFiles(
  db: Db,
  runner: string,
): Promise<string[]> {
  const rows = await run(
    db.orm
      .selectDistinct({ sha256: threadFiles.sha256 })
      .from(threadFiles)
      .innerJoin(threadCopies, eq(threadCopies.threadId, threadFiles.threadId))
      .where(
        and(
          eq(threadCopies.runnerId, runner),
          isNull(threadCopies.goneAt),
          not(
            exists(
              db.orm
                .select({ sha256: hubFiles.sha256 })
                .from(hubFiles)
                .where(eq(hubFiles.sha256, threadFiles.sha256)),
            ),
          ),
        ),
      )
      .orderBy(threadFiles.sha256),
  )
  return rows.map((row) => row.sha256)
}

/**
 * True when an entry of a live copy of any runner names the file: a file
 * that the Mac sends, so a device that reads it before it comes gets
 * `file_pending` (issue 11).
 */
export async function entryNamesFile(db: Db, sha256: string): Promise<boolean> {
  const rows = await run(
    db.orm
      .select({ sha256: threadFiles.sha256 })
      .from(threadFiles)
      .innerJoin(threadCopies, eq(threadCopies.threadId, threadFiles.threadId))
      .where(and(eq(threadFiles.sha256, sha256), isNull(threadCopies.goneAt)))
      .limit(1),
  )
  return rows.length > 0
}

/**
 * The files that the waiting and sent commands of the mailbox name: of one
 * runner, or of each runner with null. A refused command waits for no file.
 */
export async function commandFiles(
  db: Db,
  runner: string | null,
): Promise<Set<string>> {
  const rows = await run(
    db.orm
      .select({ command: mailboxCommands.command })
      .from(mailboxCommands)
      .where(
        and(
          inArray(mailboxCommands.state, ["waiting", "sent"]),
          runner === null ? undefined : eq(mailboxCommands.runnerId, runner),
        ),
      ),
  )
  return new Set(rows.flatMap((row) => namedFiles(row.command)))
}

const named = (db: Db) =>
  exists(
    db.orm
      .select({ sha256: threadFiles.sha256 })
      .from(threadFiles)
      .where(eq(threadFiles.sha256, hubFiles.sha256)),
  )

/**
 * The files that no entry names and whose last put came before `before`:
 * what the sweep may delete, unless a command names it.
 */
export async function unnamedHubFiles(db: Db, before: Date): Promise<string[]> {
  const rows = await run(
    db.orm
      .select({ sha256: hubFiles.sha256 })
      .from(hubFiles)
      .where(and(lt(hubFiles.lastPutAt, before), not(named(db)))),
  )
  return rows.map((row) => row.sha256)
}

// A waiting or sent command whose text holds the id. A second guard to the
// read of the commands at the start of the sweep, for a command that came
// after it. The id is 64 hex, so it holds no pattern character.
const commanded = (db: Db, sha256: string) =>
  exists(
    db.orm
      .select({ id: mailboxCommands.id })
      .from(mailboxCommands)
      .where(
        and(
          inArray(mailboxCommands.state, ["waiting", "sent"]),
          sql`${mailboxCommands.command}::text LIKE ${`%${sha256}%`}`,
        ),
      ),
  )

/**
 * Deletes the row of a file when no entry and no waiting or sent command
 * names it and its last put came before `before`, in one statement, so an
 * entry, a command or a put that came after the read of the sweep keeps it.
 * True when it deleted the row.
 */
export async function deleteUnnamedHubFile(
  db: Db,
  sha256: string,
  before: Date,
): Promise<boolean> {
  const rows = await run(
    db.orm
      .delete(hubFiles)
      .where(
        and(
          eq(hubFiles.sha256, sha256),
          lt(hubFiles.lastPutAt, before),
          not(named(db)),
          not(commanded(db, sha256)),
        ),
      )
      .returning({ sha256: hubFiles.sha256 }),
  )
  return rows.length > 0
}
