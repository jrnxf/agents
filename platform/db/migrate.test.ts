import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../../platform/testing/postgres"
import { migrate } from "./migrate"
import { createDb } from "./pool"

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

    // createDb listens for errors and waits for each connection to close, so
    // the drop of the database at the end cannot end an open one.
    const db = createDb(postgres.url)
    try {
      const rows = await db.query<{ name: string }>(
        "SELECT name FROM pgmigrations ORDER BY id",
      )
      expect(rows.map((row) => row.name)).toEqual(first)
    } finally {
      await db.close()
    }
  })
})
