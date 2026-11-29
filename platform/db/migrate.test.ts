import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"

import { migrate } from "./migrate"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../../tests/support/postgres"

describe("migrate", () => {
  let postgres: TestPostgres

  beforeAll(async () => {
    postgres = await startPostgres()
  }, POSTGRES_START_TIMEOUT_MS)

  afterAll(async () => {
    await postgres.stop()
  })

  test("applies the migration files in order, then applies nothing", async () => {
    const first = await migrate(postgres.url)
    expect(first).toEqual([
      "0001_init",
      "0002_sessions",
      "0003_runs",
      "0004_triggers",
      "0005_webhook_deliveries",
      "0006_claim_tokens",
      "0007_approvals",
      "0008_ledger",
      "0009_usage",
      "0010_budget",
      "0012_store",
      "0013_budget_indexes",
      "0014_machine_schedule",
      "0015_push",
      "0016_drop_usage_sample_index",
      "0017_failure_kind",
      "0018_store_writer",
    ])

    const second = await migrate(postgres.url)
    expect(second).toEqual([])
  })

  test("records the applied files in the migration table", async () => {
    await migrate(postgres.url)
    const pool = new Pool({ connectionString: postgres.url })
    try {
      const { rows } = await pool.query<{ name: string }>(
        "SELECT name FROM pgmigrations ORDER BY id"
      )
      expect(rows.map((row) => row.name)).toEqual([
        "0001_init",
        "0002_sessions",
        "0003_runs",
        "0004_triggers",
        "0005_webhook_deliveries",
        "0006_claim_tokens",
        "0007_approvals",
        "0008_ledger",
        "0009_usage",
        "0010_budget",
        "0012_store",
        "0013_budget_indexes",
        "0014_machine_schedule",
        "0015_push",
        "0016_drop_usage_sample_index",
        "0017_failure_kind",
        "0018_store_writer",
      ])
    } finally {
      await pool.end()
    }
  })

  test("gives each start its own empty database", async () => {
    const other = await postgres.createDatabase()
    const pool = new Pool({ connectionString: other })
    try {
      const { rows } = await pool.query(
        "SELECT to_regclass('pgmigrations') AS t"
      )
      expect(rows[0].t).toBeNull()
    } finally {
      await pool.end()
    }
  })
})
