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
export function createDb(
  databaseUrl: string,
  options: { onError?: (error: Error) => void } = {}
): Db {
  const pool = new Pool({ connectionString: databaseUrl })
  // An idle client can fail when the server restarts. Without a listener the
  // process would crash. Log the message only: the error text of some drivers
  // can include the connection string.
  pool.on("error", (error) => {
    if (options.onError) options.onError(error)
    else console.error(`Database pool error: ${error.message}`)
  })
  return {
    pool,
    query: async <Row extends QueryResultRow>(
      text: string,
      values?: unknown[]
    ) => (await pool.query<Row>(text, values)).rows,
    close: () => pool.end(),
  }
}
