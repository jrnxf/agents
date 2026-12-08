// The queries of the key-value store of an agent (spec 3, 6). The tools are
// in platform/tools/kv.ts. The owner writes through the store command and the
// store routes, with the checks in ./store-checks.ts.

import { and, asc, eq, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { agentStore } from "./schema"

import type { Json } from "@jrnxf/agents/chat/protocol"

import type { StoreEntry, ToolStore } from "../define"

/** Who wrote a value last. Null for a row from before migration 0018. */
export type StoreWriter = "owner" | "agent"

/** An entry as the owner sees it: with the writer of the value. */
export type OwnerStoreEntry = StoreEntry & { writtenBy: StoreWriter | null }

type StoreRow = {
  key: string
  value: unknown
  updatedAt: Date
  writtenBy: string | null
}

const columns = {
  key: agentStore.key,
  value: agentStore.value,
  updatedAt: agentStore.updatedAt,
  writtenBy: agentStore.writtenBy,
}

function keyOf(agentId: string, key: string) {
  return and(eq(agentStore.agentId, agentId), eq(agentStore.key, key))
}

// A JSON null is a value here, so the value goes in as JSON text. Drizzle
// writes a null parameter as SQL NULL.
function jsonValue(value: Json) {
  return sql`${JSON.stringify(value)}::jsonb`
}

// The API sends update times in milliseconds, and an owner write names the
// time it read. Each write moves the time forward by 1 ms at least, so two
// writes in the same millisecond still have two times.
const nextUpdate = sql`greatest(now(), ${agentStore.updatedAt} + interval '1 millisecond')`

function toEntry(row: StoreRow): OwnerStoreEntry {
  return {
    key: row.key,
    value: row.value as Json,
    updatedAt: row.updatedAt,
    writtenBy: row.writtenBy as StoreWriter | null,
  }
}

async function getEntry(
  db: Db,
  agentId: string,
  key: string,
): Promise<OwnerStoreEntry | null> {
  const rows = await run(
    db.orm.select(columns).from(agentStore).where(keyOf(agentId, key)),
  )
  const row = rows[0]
  return row === undefined ? null : toEntry(row)
}

/** Every entry of one agent, by key. */
export async function listStore(
  db: Db,
  agentId: string,
): Promise<OwnerStoreEntry[]> {
  const rows = await run(
    db.orm
      .select(columns)
      .from(agentStore)
      .where(eq(agentStore.agentId, agentId))
      .orderBy(asc(agentStore.key)),
  )
  return rows.map(toEntry)
}

async function upsert(
  db: Db,
  agentId: string,
  key: string,
  value: Json,
  writer: StoreWriter,
): Promise<OwnerStoreEntry> {
  const rows = await run(
    db.orm
      .insert(agentStore)
      .values({ agentId, key, value: jsonValue(value), writtenBy: writer })
      .onConflictDoUpdate({
        target: [agentStore.agentId, agentStore.key],
        set: {
          value: sql`excluded.value`,
          writtenBy: sql`excluded.written_by`,
          updatedAt: nextUpdate,
        },
      })
      .returning(columns),
  )
  return toEntry(rows[0] as StoreRow)
}

/**
 * The store of one agent, for the tools. The agent id is fixed here, so a
 * tool cannot reach the keys of another agent. A tool write is an agent write.
 */
export function createAgentStore(db: Db, agentId: string): ToolStore {
  return {
    get: (key) => getEntry(db, agentId, key),
    async set(key, value) {
      await upsert(db, agentId, key, value, "agent")
    },
  }
}

/**
 * The update time that an owner read, in the form the API sends: ISO 8601
 * with milliseconds. Null means the owner saw no value for the key.
 */
export type ExpectedUpdate = string | null

/** The outcome of an owner write that names the value it replaces. */
export type OwnerWriteResult =
  | { kind: "done"; entry: OwnerStoreEntry | null }
  | { kind: "stale"; current: OwnerStoreEntry | null }

// Postgres keeps microseconds and the API sends milliseconds, so the check
// compares at the precision of the API.
function sameUpdate(expected: string) {
  return sql`date_trunc('milliseconds', ${agentStore.updatedAt}) = ${expected}::timestamptz`
}

/**
 * An owner write. With no expected update it replaces the value, as the store
 * command does. With one, it writes only when the value is still the one the
 * owner read, so a save from a stale page cannot drop a newer value.
 */
export async function setOwnerValue(
  db: Db,
  agentId: string,
  key: string,
  value: Json,
  expected?: { updatedAt: ExpectedUpdate },
): Promise<OwnerWriteResult> {
  if (expected === undefined) {
    return {
      kind: "done",
      entry: await upsert(db, agentId, key, value, "owner"),
    }
  }
  const rows =
    expected.updatedAt === null
      ? await run(
          db.orm
            .insert(agentStore)
            .values({
              agentId,
              key,
              value: jsonValue(value),
              writtenBy: "owner",
            })
            .onConflictDoNothing({
              target: [agentStore.agentId, agentStore.key],
            })
            .returning(columns),
        )
      : await run(
          db.orm
            .update(agentStore)
            .set({
              value: jsonValue(value),
              writtenBy: "owner",
              updatedAt: nextUpdate,
            })
            .where(and(keyOf(agentId, key), sameUpdate(expected.updatedAt)))
            .returning(columns),
        )
  const row = rows[0]
  if (row !== undefined) return { kind: "done", entry: toEntry(row) }
  return { kind: "stale", current: await getEntry(db, agentId, key) }
}

/**
 * Deletes a key when its value is still the one the owner read. A key that is
 * gone already counts as done, because the owner wanted it gone.
 */
export async function deleteOwnerValue(
  db: Db,
  agentId: string,
  key: string,
  expectedUpdatedAt: string,
): Promise<OwnerWriteResult> {
  const rows = await run(
    db.orm
      .delete(agentStore)
      .where(and(keyOf(agentId, key), sameUpdate(expectedUpdatedAt)))
      .returning({ key: agentStore.key }),
  )
  if (rows.length > 0) return { kind: "done", entry: null }
  const current = await getEntry(db, agentId, key)
  return current === null
    ? { kind: "done", entry: null }
    : { kind: "stale", current }
}
