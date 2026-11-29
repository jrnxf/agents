// The queries of the session store. Adapted from the Postgres reference
// adapter of the Claude Agent SDK repository (release v0.3.332):
// https://github.com/anthropics/claude-agent-sdk-typescript/blob/e774912de028d8510dd353577571cc957efa028b/examples/session-stores/postgres/src/PostgresSessionStore.ts
//
// Licence of the source: the package.json of the example says "license":
// "MIT". The LICENSE.md of the repository says: "© Anthropic PBC. All rights
// reserved. Use is subject to Anthropic's Commercial Terms of Service
// (https://www.anthropic.com/legal/commercial-terms)."
//
// The adapter that the SDK calls is platform/runtime/session-store.ts. The
// queries live here because SQL stays in platform/db/ (spec 12), and this
// module does not import the SDK: the types below are structural copies.

import type { Db } from "./pool"

export type SessionEntryKey = {
  projectKey: string
  sessionId: string
  /** Undefined is the main transcript. */
  subpath?: string
}

/** One transcript line. The store passes it through and does not read it. */
export type SessionEntry = {
  type: string
  uuid?: string
  timestamp?: string
  [key: string]: unknown
}

export async function insertSessionEntries(
  db: Db,
  key: SessionEntryKey,
  entries: readonly SessionEntry[]
): Promise<void> {
  if (entries.length === 0) return
  // One multi-row INSERT keeps the order of the batch in the identity column.
  // The key repeats in each row. Only uuid and entry change.
  const values: unknown[] = [key.projectKey, key.sessionId, key.subpath ?? null]
  const rows = entries.map((entry) => {
    values.push(typeof entry.uuid === "string" ? entry.uuid : null)
    values.push(JSON.stringify(entry))
    const at = values.length
    return `($1, $2, $3, $${at - 1}, $${at}::json)`
  })
  // The only conflict is the unique uuid index, so a repeated entry is a
  // no-op.
  await db.query(
    `INSERT INTO session_entries (project_key, session_id, subpath, uuid, entry)
     VALUES ${rows.join(", ")}
     ON CONFLICT DO NOTHING`,
    values
  )
}

/** Returns the entries of one key in append order, or null if none exist. */
export async function selectSessionEntries(
  db: Db,
  key: SessionEntryKey
): Promise<SessionEntry[] | null> {
  // IS NOT DISTINCT FROM matches NULL to NULL, which is the main transcript.
  const rows = await db.query<{ entry: SessionEntry }>(
    `SELECT entry FROM session_entries
     WHERE project_key = $1 AND session_id = $2
       AND subpath IS NOT DISTINCT FROM $3
     ORDER BY id`,
    [key.projectKey, key.sessionId, key.subpath ?? null]
  )
  return rows.length > 0 ? rows.map((row) => row.entry) : null
}

/** Lists the main transcripts of one project with their last write time. */
export async function selectSessions(
  db: Db,
  projectKey: string
): Promise<{ sessionId: string; mtime: number }[]> {
  const rows = await db.query<{ session_id: string; mtime: Date }>(
    `SELECT session_id, max(created_at) AS mtime FROM session_entries
     WHERE project_key = $1 AND subpath IS NULL
     GROUP BY session_id
     ORDER BY mtime DESC`,
    [projectKey]
  )
  // pg parses the timestamp to a Date, which drops the microseconds. So the
  // value is whole milliseconds, as the contract asks.
  return rows.map((row) => ({
    sessionId: row.session_id,
    mtime: row.mtime.getTime(),
  }))
}

/**
 * Deletes one subpath, or with no subpath the whole session with all its
 * subpaths.
 */
export async function deleteSessionEntries(
  db: Db,
  key: SessionEntryKey
): Promise<void> {
  if (key.subpath === undefined) {
    await db.query(
      `DELETE FROM session_entries WHERE project_key = $1 AND session_id = $2`,
      [key.projectKey, key.sessionId]
    )
  } else {
    await db.query(
      `DELETE FROM session_entries
       WHERE project_key = $1 AND session_id = $2 AND subpath = $3`,
      [key.projectKey, key.sessionId, key.subpath]
    )
  }
}

/** Lists the subpaths (subagent transcripts) of one session. */
export async function selectSessionSubpaths(
  db: Db,
  key: { projectKey: string; sessionId: string }
): Promise<string[]> {
  const rows = await db.query<{ subpath: string }>(
    `SELECT DISTINCT subpath FROM session_entries
     WHERE project_key = $1 AND session_id = $2 AND subpath IS NOT NULL`,
    [key.projectKey, key.sessionId]
  )
  return rows.map((row) => row.subpath)
}
