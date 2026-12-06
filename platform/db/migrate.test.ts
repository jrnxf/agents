import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../../platform/testing/postgres"
import { migrate } from "./migrate"

describe("migrate", () => {
  let postgres: TestPostgres

  beforeAll(async () => {
    postgres = await startPostgres()
  }, POSTGRES_START_TIMEOUT_MS)

  afterAll(async () => {
    await postgres?.stop()
  })

  test("applies the migration files, then applies nothing", async () => {
    const first = await migrate(postgres.url)
    expect(first.length).toBeGreaterThan(0)
    expect(first).toEqual([...first].toSorted())

    expect(await migrate(postgres.url)).toEqual([])

    const pool = new Pool({ connectionString: postgres.url })
    try {
      const { rows } = await pool.query<{ name: string }>(
        "SELECT name FROM pgmigrations ORDER BY id",
      )
      expect(rows.map((row) => row.name)).toEqual(first)
    } finally {
      await pool.end()
    }
  })
})
