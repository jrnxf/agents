import { Pool, type PoolConfig, type QueryResultRow } from "pg"

export type Db = {
  pool: Pool
  /** Runs one statement with positional parameters and returns the rows. */
  query: <Row extends QueryResultRow>(
    text: string,
    values?: unknown[]
  ) => Promise<Row[]>
  /** Ends the pool. It returns when every connection is closed. */
  close: () => Promise<void>
}

// Raw SQL stays inside platform/db/. Other modules call typed functions that
// wrap this helper.
export function createDb(
  databaseUrl: string,
  options: {
    onError?: (error: Error) => void
    pool?: Pick<PoolConfig, "application_name" | "max">
  } = {}
): Db {
  const pool = new Pool({ ...options.pool, connectionString: databaseUrl })
  // An idle client can fail when the server restarts. Without a listener the
  // process would crash. Log the message only: the error text of some drivers
  // can include the connection string.
  pool.on("error", (error) => {
    if (options.onError) options.onError(error)
    else console.error(`Database pool error: ${error.message}`)
  })
  // `pool.end` returns before its connections are closed. A server that stops
  // then ends them itself, and the pool reports an error for each.
  let connections = 0
  let allClosed: () => void = () => undefined
  pool.on("connect", () => connections++)
  pool.on("remove", () => {
    if (--connections === 0) allClosed()
  })
  return {
    pool,
    query: async <Row extends QueryResultRow>(
      text: string,
      values?: unknown[]
    ) => (await pool.query<Row>(text, values)).rows,
    close: async () => {
      await pool.end()
      if (connections > 0) {
        await new Promise<void>((resolve) => {
          allClosed = resolve
        })
      }
    },
  }
}
