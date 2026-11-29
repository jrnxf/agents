// The queries of the key-value store of an agent (spec 3, 6). The tools are
// in platform/tools/kv.ts.

import type { StoreEntry, ToolStore } from "../define"
import type { Json } from "../runtime/events"
import type { Db } from "./pool"

type StoreRow = { key: string; value: Json; updated_at: Date }

function toEntry(row: StoreRow): StoreEntry {
  return { key: row.key, value: row.value, updatedAt: row.updated_at }
}

/** Every entry of one agent, by key. */
export async function listStore(
  db: Db,
  agentId: string
): Promise<StoreEntry[]> {
  const rows = await db.query<StoreRow>(
    `SELECT key, value, updated_at FROM agent_store
     WHERE agent_id = $1 ORDER BY key`,
    [agentId]
  )
  return rows.map(toEntry)
}

/**
 * The store of one agent, for the tools. The agent id is fixed here, so a
 * tool cannot reach the keys of another agent.
 */
export function createAgentStore(db: Db, agentId: string): ToolStore {
  return {
    async get(key) {
      const rows = await db.query<StoreRow>(
        `SELECT key, value, updated_at FROM agent_store
         WHERE agent_id = $1 AND key = $2`,
        [agentId, key]
      )
      const row = rows[0]
      return row === undefined ? null : toEntry(row)
    },
    async set(key, value) {
      await db.query(
        `INSERT INTO agent_store (agent_id, key, value)
         VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (agent_id, key)
         DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [agentId, key, JSON.stringify(value)]
      )
    },
  }
}
