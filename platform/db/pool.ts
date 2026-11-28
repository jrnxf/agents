import { Pool, type QueryResultRow } from "pg"

export type Db = {
  pool: Pool
  /** Runs one statement with positional parameters and returns the rows. */
  query: <Row extends QueryResultRow>(
    text: string,
    values?: unknown[]
  ) => Promise<Row[]>
  close: () => Promise<void>
}

// Raw SQL stays inside platform/db/. Other modules call typed functions that
// wrap this helper.
export function createDb(databaseUrl: string): Db {
  const pool = new Pool({ connectionString: databaseUrl })
  return {
    pool,
    query: async <Row extends QueryResultRow>(
      text: string,
      values?: unknown[]
    ) => (await pool.query<Row>(text, values)).rows,
    close: () => pool.end(),
  }
}
