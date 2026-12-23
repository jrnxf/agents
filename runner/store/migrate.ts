// The schema version of the store, and the steps that reach it. The version
// lives in the database as `PRAGMA user_version`.
import { sql } from "drizzle-orm"

import { run } from "./run"

import type { Database } from "bun:sqlite"
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite"

/** The schema version that this code reads and writes. */
export const SCHEMA_VERSION = 10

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

// Version 4: the head commit that the owner approved for the runner's own
// merge when green mark, so the mark survives a restart (spec 5.9).
const VERSION_4 = `
ALTER TABLE pull_requests ADD COLUMN approved_head TEXT;
`

// Version 5: the attachment store (runner issue 09, spec 5.16). A ref names
// no foreign key: the `hub` owner is no thread, and the sweep reads refs
// before it removes a file.
const VERSION_5 = `
CREATE TABLE attachments (
  hash TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  media_type TEXT,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  name TEXT NOT NULL,
  uploaded_at INTEGER NOT NULL,
  last_upload_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
CREATE TABLE attachment_refs (
  owner TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (owner, hash)
) STRICT, WITHOUT ROWID;
CREATE INDEX attachment_refs_hash ON attachment_refs (hash);
`

// Version 6: auto-fix of a failed check (tools for threads issue 07). The
// `settings` table holds one row, made here, with the default of each new
// pull request. `fix_head` is the head commit of the last fix notice of a
// pull request, so one commit gets one notice.
const VERSION_6 = `
CREATE TABLE settings (
  key INTEGER PRIMARY KEY NOT NULL CHECK (key = 1),
  auto_fix INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO settings (key) VALUES (1);
ALTER TABLE pull_requests ADD COLUMN fix_head TEXT;
`

// Version 7: the seen mark of each thread (protocol 5.16).
const VERSION_7 = `
ALTER TABLE threads ADD COLUMN seen_seq INTEGER NOT NULL DEFAULT 0;
`

// Version 8: the age of the state of each thread (protocol 5.17, the
// summary facts). The host sets both columns at its first load. The four
// facts of the log are not columns: the host folds them from the log, which
// it reads at load in any case.
const VERSION_8 = `
ALTER TABLE threads ADD COLUMN state_name TEXT;
ALTER TABLE threads ADD COLUMN state_since INTEGER;
`

// Version 9: the runner switches of Settings (desktop shell spec 5.14): the
// keep-awake and "resume a cut turn" on the settings row, and the override of
// "resume a cut turn" for each repository. A repository with no row takes the
// default of the settings row.
const VERSION_9 = `
ALTER TABLE settings ADD COLUMN keep_awake TEXT NOT NULL DEFAULT 'power'
  CHECK (keep_awake IN ('off', 'power', 'battery'));
ALTER TABLE settings ADD COLUMN resume_cut_turn INTEGER NOT NULL DEFAULT 1;
CREATE TABLE repository_settings (
  repository TEXT PRIMARY KEY NOT NULL,
  resume_cut_turn INTEGER NOT NULL
) STRICT;
`

// Version 10: the ACP agents of the owner (more drivers spec 5.10), and
// the receipts of the commands of the runner itself (`acp_agent.add` and
// `acp_agent.remove`). A receipt keeps an HMAC of its command
// (`./receipt-key.ts`), not the command: an add holds the environment of
// the agent, and a remove must leave no copy of it. `modes` and `models`
// hold the lists of the last session of the agent, as JSON text, or null
// before one. A step runs by its place in STEPS, so a dev store from an
// earlier build of this branch, at version 8 or 9, skipped the step of main
// with that number. Delete such a store: it opens, but it is broken.
const VERSION_10 = `
CREATE TABLE IF NOT EXISTS acp_agents (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  command TEXT NOT NULL,
  args TEXT NOT NULL,
  env TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  modes TEXT,
  models TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS runner_receipts (
  command TEXT PRIMARY KEY NOT NULL,
  digest TEXT NOT NULL,
  receipt TEXT NOT NULL
) STRICT;
`

// The step to each version, in order: STEPS[n] takes version n to n + 1.
const STEPS = [
  VERSION_1,
  VERSION_2,
  VERSION_3,
  VERSION_4,
  VERSION_5,
  VERSION_6,
  VERSION_7,
  VERSION_8,
  VERSION_9,
  VERSION_10,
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
      for (const step of STEPS.slice(version())) client.exec(step)
      client.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    })
    .immediate()
}
