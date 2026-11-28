import { fileURLToPath } from "node:url"

import { runner } from "node-pg-migrate"

import { loadConfig } from "../config"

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

if (import.meta.main) {
  const { databaseUrl } = loadConfig(process.env)
  const applied = await migrate(databaseUrl)
  console.log(
    applied.length > 0
      ? `Applied: ${applied.join(", ")}`
      : "No migrations to apply"
  )
}
