// A service for the UI work. It starts a throwaway Postgres, applies the
// migrations, loads the fixture agents and plays recorded runs with the fake
// runner. No model runs and no real key is used. Stop it with Ctrl-C.
//
//   bun run build && bun scripts/dev-service.ts
//
// Two optional variables change what a run of the `echo` agent plays:
//   FAKE_RECORDING  a recording of tests/fixtures/sdk with the tools of that
//                   agent. `echo-read` (the default) is 2 steps, `notes-plan`
//                   is 12 steps, enough to fold the earlier ones.
//   FAKE_DELAY_MS   milliseconds between two messages (the default is 30).
//                   A larger value keeps a run live for longer.
import { join } from "node:path"

import { z } from "zod"

import { loadConfig } from "@/platform/config"
import { createDb } from "@/platform/db/pool"
import { migrate } from "@/platform/db/migrate"
import { startServer } from "@/platform/http/server"
import { loadRegistry } from "@/platform/registry"
import { createExecutor } from "@/platform/runs/executor"
import { createFakeRunner } from "@/platform/runtime/fake-runner"

import { startPostgres } from "../tests/support/postgres"

const port = Number(process.env.LISTEN_PORT ?? "3000")
const fake = z
  .object({
    FAKE_RECORDING: z
      .string()
      .regex(/^[a-z0-9.-]+$/)
      .default("echo-read"),
    FAKE_DELAY_MS: z.coerce.number().int().min(0).max(60_000).default(30),
  })
  .parse(process.env)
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
  // A delay between messages, so the run page shows events arriving.
  runner: createFakeRunner({
    recordings: fake.FAKE_RECORDING,
    delayMs: fake.FAKE_DELAY_MS,
  }),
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
