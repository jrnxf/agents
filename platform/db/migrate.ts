import { fileURLToPath } from "node:url"

import { runner } from "node-pg-migrate"

const migrationsDir = fileURLToPath(new URL("./migrations", import.meta.url))

/** Applies the files in `migrations/` that are not applied yet, in order. */
export async function migrate(databaseUrl: string): Promise<string[]> {
  const applied = await runner({
    databaseUrl,
    dir: migrationsDir,
    migrationsTable: "pgmigrations",
    direction: "up",
    // Two starting processes must not both apply a file.
    advisoryLockMode: "wait",
    singleTransaction: true,
    log: () => undefined,
  })
  return applied.map((migration) => migration.name)
}
