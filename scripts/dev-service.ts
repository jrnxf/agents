// A service for the UI work. It starts a throwaway Postgres, applies the
// migrations, loads the fixture agents and plays recorded runs with the fake
// runner. No model runs and no real key is used. Stop it with Ctrl-C.
//
//   bun run build && bun scripts/dev-service.ts
import { join } from "node:path"

import { loadConfig } from "@/platform/config"
import { createDb } from "@/platform/db/pool"
import { migrate } from "@/platform/db/migrate"
import { startServer } from "@/platform/http/server"
import { loadRegistry } from "@/platform/registry"
import { createExecutor } from "@/platform/runs/executor"
import { createFakeRunner } from "@/platform/runtime/fake-runner"

import { startPostgres } from "../tests/support/postgres"

const port = Number(process.env.LISTEN_PORT ?? "3000")
const postgres = await startPostgres()
const config = loadConfig({
  DATABASE_URL: postgres.url,
  PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
  LISTEN_PORT: String(port),
})
await migrate(config.databaseUrl)

const registry = await loadRegistry(
  join(import.meta.dir, "../tests/fixtures/agents")
)
const db = createDb(config.databaseUrl)
const executor = createExecutor({
  db,
  registry,
  // A short delay between messages, so the run page shows events arriving.
  runner: createFakeRunner({ recordings: "echo-read", delayMs: 30 }),
  liveRunLimit: config.liveRunLimit,
})
const server = startServer({
  config,
  deps: { registry, db, executor },
  staticDir: join(import.meta.dir, "../web/dist"),
})
console.log(`Service at ${server.url}`)

let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  await server.stop()
  await db.close()
  await postgres.stop()
  process.exit(0)
}
process.on("SIGINT", () => void stop())
process.on("SIGTERM", () => void stop())
