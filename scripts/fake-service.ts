// The service that the UI work and the browser tests share. It starts a
// throwaway Postgres, applies the migrations, loads the fixture agents and
// plays recorded runs with the fake runner. No model runs and no real key is
// used.
import { join } from "node:path"

import { loadConfig } from "@/platform/config"
import { createDb } from "@/platform/db/pool"
import { migrate } from "@/platform/db/migrate"
import { startServer } from "@/platform/http/server"
import { loadRegistry } from "@/platform/registry"
import { createExecutor } from "@/platform/runs/executor"
import { createFakeRunner } from "@/platform/runtime/fake-runner"
import { startTriggers, type Triggers } from "@/platform/triggers/queue"

import { startPostgres } from "../tests/support/postgres"

export type FakeServiceOptions = {
  /** The port to listen on. 0 asks the system for a free one. */
  port?: number
  /** A recording of tests/fixtures/sdk, played for each run. */
  recording: string
  /** Milliseconds between two messages of a recording. */
  delayMs: number
  /** Milliseconds before a text or thinking delta. The default is delayMs. */
  deltaDelayMs?: number
  /** The built UI. The default is web/dist. */
  staticDir?: string
}

export type FakeService = {
  readonly url: string
  stop(): Promise<void>
}

// The origin check of the service needs the port in the config, so the port
// must be known before the server starts. A short bind finds a free one.
async function freePort(): Promise<number> {
  const probe = Bun.serve({ port: 0, fetch: () => new Response("") })
  const port = probe.port
  if (port === undefined) throw new Error("No free port")
  await probe.stop(true)
  return port
}

export async function startFakeService(
  options: FakeServiceOptions
): Promise<FakeService> {
  const port = options.port ?? (await freePort())
  const postgres = await startPostgres()
  let db: ReturnType<typeof createDb> | undefined
  let server: ReturnType<typeof startServer> | undefined
  let executor: ReturnType<typeof createExecutor> | undefined
  let triggers: Triggers | undefined
  try {
    const config = loadConfig({
      DATABASE_URL: postgres.url,
      PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
      LISTEN_PORT: String(port),
    })
    await migrate(config.databaseUrl)
    const registry = await loadRegistry(
      join(import.meta.dir, "../tests/fixtures/agents")
    )
    db = createDb(config.databaseUrl)
    executor = createExecutor({
      db,
      registry,
      runner: createFakeRunner({
        recordings: options.recording,
        delayMs: options.delayMs,
        deltaDelayMs: options.deltaDelayMs,
      }),
      liveRunLimit: config.liveRunLimit,
    })
    server = startServer({
      config,
      deps: { registry, db, executor },
      staticDir: options.staticDir ?? join(import.meta.dir, "../web/dist"),
    })
    triggers = await startTriggers({
      databaseUrl: config.databaseUrl,
      db,
      registry,
      executor,
    })
  } catch (error) {
    await triggers?.stop()
    await server?.stop()
    await executor?.close()
    await db?.close()
    await postgres.stop()
    throw error
  }
  const running = { server, db, executor, postgres, triggers }
  return {
    url: running.server.url,
    async stop() {
      // The queue stops first, so no slot starts a run during the stop.
      await running.triggers.stop()
      // The live runs end first: they write to the pool. A new run gets 503
      // once the executor is closed. The pool closes after the server.
      await running.executor.close()
      await running.server.stop()
      await running.db.close()
      await running.postgres.stop()
    },
  }
}
