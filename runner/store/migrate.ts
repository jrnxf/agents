// The schema version of the store, and the steps that reach it. The version
// lives in the database as `PRAGMA user_version`.
import { sql } from "drizzle-orm"

import { run } from "./run"

import type { Database } from "bun:sqlite"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** The schema version that this code reads and writes. */
export const SCHEMA_VERSION = 1

// Version 1: the tables of runner spec 5.2. Each one matches ./schema.ts.
const VERSION_1 = `
CREATE TABLE threads (
  id TEXT PRIMARY KEY NOT NULL,
  log_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  place TEXT NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  recoveries INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE entries (
  thread TEXT NOT NULL,
  seq INTEGER NOT NULL,
  turn TEXT,
  body TEXT NOT NULL,
  PRIMARY KEY (thread, seq)
) STRICT, WITHOUT ROWID;
CREATE TABLE receipts (
  thread TEXT NOT NULL,
  command TEXT NOT NULL,
  body TEXT NOT NULL,
  receipt TEXT NOT NULL,
  PRIMARY KEY (thread, command)
) STRICT, WITHOUT ROWID;
CREATE TABLE queued (
  thread TEXT NOT NULL,
  place INTEGER NOT NULL,
  turn TEXT,
  message TEXT,
  PRIMARY KEY (thread, place),
  CHECK ((place = 0) = (turn IS NOT NULL)),
  CHECK ((place = 0) = (message IS NULL))
) STRICT, WITHOUT ROWID;
CREATE TABLE driver (
  thread TEXT PRIMARY KEY NOT NULL,
  data TEXT,
  process_group INTEGER,
  process_started_at INTEGER
) STRICT;
`

/**
 * Brings the database to `SCHEMA_VERSION`, in one transaction. A database of
 * a newer version stays as it is, and the call throws: this code would
 * write rows that the newer one does not expect.
 */
export function migrate(client: Database, orm: BunSQLiteDatabase): void {
  // `get` of a raw query gives the values of the row, so read it with `all`.
  function version(): number {
    const [row] = run(() =>
      orm.all<{ user_version: number }>(sql`PRAGMA user_version`),
    )
    const found = row?.user_version ?? 0
    if (found > SCHEMA_VERSION) {
      throw new Error(
        `The store has schema version ${found}, and this runner knows ${SCHEMA_VERSION}.`,
      )
    }
    return found
  }
  if (version() === SCHEMA_VERSION) return
  client
    .transaction(() => {
      // Read again under the write lock: another process can open the same
      // fresh file and write version 1 first.
      if (version() === SCHEMA_VERSION) return
      client.exec(VERSION_1)
      client.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    })
    .immediate()
}
