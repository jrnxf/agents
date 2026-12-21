import type { Db } from "../db/pool"

/**
 * Empties each table of a migrated test database and restarts its identity
 * counters, so the next test starts with the state of a new database. The
 * table of the migrations stays, so nothing runs again.
 *
 * A test file migrates once in `beforeAll` and calls this before each test
 * that needs a clean start. Measured at 35ms to 168ms for one reset, against
 * 140ms to 242ms for a CREATE DATABASE and a migration (a busy machine took
 * 0.3s to 0.5s, and one CREATE DATABASE took 4.4s).
 *
 * The list of tables comes from the database, so a new migration needs no
 * change here. Stop every executor, queue and timer of the last test before
 * the call: a write that lands during the TRUNCATE waits for it, and one that
 * lands after it stays in the next test.
 *
 * A test of the migration itself needs its own database, not this reset.
 */
export async function resetDb(db: Db): Promise<void> {
  const rows = await db.query<{ name: string }>(
    `SELECT quote_ident(tablename) AS name FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> 'pgmigrations'`,
  )
  if (rows.length === 0) throw new Error("No tables to empty.")
  await db.query(
    `TRUNCATE ${rows.map((row) => row.name).join(", ")} RESTART IDENTITY CASCADE`,
  )
}
