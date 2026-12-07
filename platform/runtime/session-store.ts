// The Postgres session store of the Agent SDK (spec 5.5). Adapted from the
// Postgres reference adapter of the Claude Agent SDK repository (release
// v0.3.332):
// https://github.com/anthropics/claude-agent-sdk-typescript/blob/e774912de028d8510dd353577571cc957efa028b/examples/session-stores/postgres/src/PostgresSessionStore.ts
//
// Licence of the source: the package.json of the example says "license":
// "MIT". The LICENSE.md of the repository says: "© Anthropic PBC. All rights
// reserved. Use is subject to Anthropic's Commercial Terms of Service
// (https://www.anthropic.com/legal/commercial-terms)."
//
// Changes from the reference: the queries are in platform/db/sessions.ts
// (spec 12), the migration 0002_sessions.sql makes the table (no
// ensureSchema), the table name is fixed, entries are json and not jsonb, and
// a repeated uuid is stored once. The migration says why.

import {
  deleteSessionEntries,
  insertSessionEntries,
  selectSessionEntries,
  selectSessions,
  selectSessionSubpaths,
} from "../db/sessions"

import type {
  SessionKey,
  SessionStore,
  SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk"

import type { Db } from "../db/pool"

/**
 * Pass it as `sessionStore` to `query()` with `sessionStoreFlush: "eager"`.
 * The SDK derives `projectKey` from the resolved `cwd`, so each agent keeps
 * its sessions under its own working directory.
 *
 * `listSessionSummaries` is left out, as in the reference: the SDK then
 * builds the list of `listSessions()` from `listSessions` and `load`.
 */
export class PostgresSessionStore implements SessionStore {
  constructor(private readonly db: Db) {}

  async append(key: SessionKey, entries: SessionStoreEntry[]): Promise<void> {
    await insertSessionEntries(this.db, key, entries)
  }

  async load(key: SessionKey): Promise<SessionStoreEntry[] | null> {
    return selectSessionEntries(this.db, key)
  }

  async listSessions(
    projectKey: string,
  ): Promise<Array<{ sessionId: string; mtime: number }>> {
    return selectSessions(this.db, projectKey)
  }

  /** A main key also deletes the subpaths of the session. */
  async delete(key: SessionKey): Promise<void> {
    await deleteSessionEntries(this.db, key)
  }

  async listSubkeys(key: {
    projectKey: string
    sessionId: string
  }): Promise<string[]> {
    return selectSessionSubpaths(this.db, key)
  }
}
