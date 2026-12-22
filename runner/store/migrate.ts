// The schema version of the store, and the steps that reach it. The version
// lives in the database as `PRAGMA user_version`.
import { sql } from "drizzle-orm"
import { homedir } from "node:os"

import { covers, realFolder } from "../repositories/path"
import { run } from "./run"
import { repositories, threads } from "./schema"

import type { Database } from "bun:sqlite"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** The schema version that this code reads and writes. */
export const SCHEMA_VERSION = 6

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

// Version 2: the `runner` table. It holds one row, the id of this runner,
// which the store makes at its first open. The fixed key keeps it one row.
const VERSION_2 = `
CREATE TABLE runner (
  key INTEGER PRIMARY KEY NOT NULL CHECK (key = 1),
  id TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
`

// Version 3: the `pull_requests` table of the watch (tools for threads spec
// 5.12).
const VERSION_3 = `
CREATE TABLE pull_requests (
  thread TEXT NOT NULL,
  repository TEXT NOT NULL,
  number INTEGER NOT NULL,
  linked_by TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  read TEXT NOT NULL,
  read_at INTEGER,
  auto_fix INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  merge_mark INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (thread, repository, number)
) STRICT, WITHOUT ROWID;
`

// Version 4: the `repositories` table of the trust mark (runner spec 5.11
// and 5.16), and the marks of the first start of this round.
const VERSION_4_TABLE = `
CREATE TABLE repositories (
  id TEXT PRIMARY KEY NOT NULL,
  folder TEXT NOT NULL UNIQUE,
  repository TEXT,
  added_at INTEGER NOT NULL,
  trusted_at INTEGER
) STRICT;
`

/**
 * The marks of the first start of this round (runner spec 5.11). The owner
 * ran a thread in each folder of the places of the threads, so each one gets
 * a mark, at its real path. The step skips the home folder and each folder
 * that holds it: a mark there would trust each folder below it. A folder
 * that is gone gets no row. The step runs once, when the store reaches
 * version 4, so it never marks a folder again.
 */
function markFirstFolders(orm: BunSQLiteDatabase) {
  const home = realFolder(homedir()) ?? homedir()
  const now = Date.now()
  const rows = run(() =>
    orm.select({ place: threads.place }).from(threads).all(),
  )
  const folders = new Set<string>()
  for (const row of rows) {
    let folder: unknown
    try {
      folder = (JSON.parse(row.place) as { folder?: unknown }).folder
    } catch {
      continue
    }
    if (typeof folder !== "string" || folder === "") continue
    const real = realFolder(folder)
    if (real === null || covers(real, home)) continue
    folders.add(real)
  }
  for (const folder of folders) {
    run(() =>
      orm
        .insert(repositories)
        .values({
          id: crypto.randomUUID(),
          folder,
          repository: null,
          addedAt: now,
          trustedAt: now,
        })
        .onConflictDoNothing()
        .run(),
    )
  }
}

// Version 6: the `worktrees` table of the worktree place (runner spec 5.12
// and 5.16).
const VERSION_6 = `
CREATE TABLE worktrees (
  thread TEXT PRIMARY KEY NOT NULL,
  main TEXT NOT NULL,
  folder TEXT NOT NULL,
  branch TEXT NOT NULL,
  base TEXT NOT NULL,
  snapshot TEXT,
  removed_at INTEGER
) STRICT, WITHOUT ROWID;
`

/** One step: SQL text, or a function that runs in the same transaction. */
type Step = string | ((orm: BunSQLiteDatabase) => void)

// The step to each version, in order: STEPS[n] takes version n to n + 1.
const STEPS: Step[][] = [
  [VERSION_1],
  [VERSION_2],
  [VERSION_3],
  [VERSION_4_TABLE, markFirstFolders],
  // Version 5 is held by another branch that lands first.
  [],
  [VERSION_6],
]

/**
 * Brings the database to `SCHEMA_VERSION`, in one transaction, through each
 * step after its version. A database of a newer version stays as it is, and
 * the call throws: this code would write rows that the newer one does not
 * expect.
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
      // file and migrate it first.
      for (const steps of STEPS.slice(version())) {
        for (const step of steps) {
          if (typeof step === "string") client.exec(step)
          else step(orm)
        }
      }
      client.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    })
    .immediate()
}
