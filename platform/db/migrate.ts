import { runner } from "node-pg-migrate"
import { fileURLToPath } from "node:url"
import { Client } from "pg"

const migrationsDir = fileURLToPath(new URL("./migrations", import.meta.url))

/**
 * Applies the files in `migrations/` that are not applied yet, in order. It
 * returns when its connection is closed.
 */
export async function migrate(databaseUrl: string): Promise<string[]> {
  // The runner ends a client of its own with no wait and with no error
  // listener. A drop of the database just after the return (a test platform
  // closes) then ends that connection, and its error reaches no listener and
  // fails the process. So the client is ours, and the end is awaited.
  const client = new Client({ connectionString: databaseUrl })
  // A lost connection fails the next query of the runner, so the error here
  // only needs a listener. Log the message only: the error text of some
  // drivers can include the connection string.
  client.on("error", (error) => {
    console.error(`Migration connection error: ${error.message}`)
  })
  await client.connect()
  try {
    const applied = await runner({
      dbClient: client,
      dir: migrationsDir,
      migrationsTable: "pgmigrations",
      direction: "up",
      // Two starting processes must not both apply a file.
      advisoryLockMode: "wait",
      singleTransaction: true,
      log: () => undefined,
    })
    return applied.map((migration) => migration.name)
  } finally {
    // An end that fails leaves no connection to wait for, and must not hide
    // the error of the runner.
    await client.end().catch(() => undefined)
  }
}
