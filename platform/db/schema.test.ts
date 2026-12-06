// The bug: a migration renames, retypes or adds a column, or changes a primary
// key, and the Drizzle schema still type-checks, so a query fails only on the
// host. An upsert needs the key as its conflict target.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { is } from "drizzle-orm"
import { getTableConfig, PgTable } from "drizzle-orm/pg-core"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import * as schema from "./schema"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const tables = Object.values(schema).filter((value) => is(value, PgTable))

test.each(tables.map((table) => [getTableConfig(table).name, table]))(
  "the schema of %s matches its table after the migrations",
  async (name, table) => {
    const rows = await db.query<{
      name: string
      type: string
      not_null: boolean
      primary: boolean
    }>(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
              a.attnotnull AS not_null,
              EXISTS (
                SELECT 1 FROM pg_index i
                WHERE i.indrelid = a.attrelid AND i.indisprimary
                  AND a.attnum = ANY (i.indkey)
              ) AS primary
       FROM pg_attribute a
       WHERE a.attrelid = to_regclass($1) AND a.attnum > 0
         AND NOT a.attisdropped
       ORDER BY a.attname`,
      [`public.${name}`],
    )
    const config = getTableConfig(table as PgTable)
    const keyed = new Set(
      config.primaryKeys.flatMap((key) => key.columns.map((c) => c.name)),
    )
    const declared = config.columns
      .map((column) => ({
        name: column.name,
        // A serial column is an integer column with a sequence default.
        type: column
          .getSQLType()
          .replaceAll(" ", "")
          .replace(/^(big)?serial$/, (_, big) => (big ? "bigint" : "integer")),
        not_null: column.notNull,
        primary: column.primary || keyed.has(column.name),
      }))
      .toSorted((a, b) => a.name.localeCompare(b.name))
    expect(declared).toEqual(
      rows.map((row) => ({ ...row, type: row.type.replaceAll(" ", "") })),
    )
  },
)
