// A test db that runs a hook before each statement, so a test can make a
// statement fail or wait. The hook sees the statements of `db.query`, of the
// Drizzle builder (`db.orm`, which sends its SQL through the pool) and of a
// client from `db.pool.connect()`. It sees only promise queries: a callback
// or a cursor goes past it.

import { drizzle } from "drizzle-orm/node-postgres"
import type { Pool, PoolClient, QueryConfig } from "pg"

import type { Db } from "@/platform/db/pool"
import * as schema from "@/platform/db/schema"

export type StatementHook = (
  text: string,
  values: readonly unknown[] | undefined
) => Promise<void> | void

type Query = (config: string | QueryConfig, values?: unknown[]) => unknown

function hooked(query: Query, hook: StatementHook): Query {
  return async (config, values) => {
    const text = typeof config === "string" ? config : config.text
    const params =
      values ?? (typeof config === "string" ? undefined : config.values)
    await hook(text, params)
    return query(config, values)
  }
}

// A proxy that keeps every member of `target` and replaces some.
function replacing<T extends object>(
  target: T,
  replace: Partial<Record<keyof T, unknown>>
): T {
  return new Proxy(target, {
    get(inner, prop) {
      if (Object.hasOwn(replace, prop)) {
        return replace[prop as keyof T]
      }
      const value: unknown = Reflect.get(inner, prop, inner)
      return typeof value === "function"
        ? (value as (...args: unknown[]) => unknown).bind(inner)
        : value
    },
  })
}

export function hookedDb(db: Db, hook: StatementHook): Db {
  const pool = replacing<Pool>(db.pool, {
    query: hooked(db.pool.query.bind(db.pool) as Query, hook),
    connect: async () => {
      const client = await db.pool.connect()
      return replacing<PoolClient>(client, {
        query: hooked(client.query.bind(client) as Query, hook),
      })
    },
  })
  return {
    ...db,
    pool,
    orm: drizzle({ client: pool, schema }),
    query: async (text, values) => {
      await hook(text, values)
      return db.query(text, values)
    },
  }
}
