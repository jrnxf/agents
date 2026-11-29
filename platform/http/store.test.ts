import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { loadConfig } from "@/platform/config"
import {
  defineAgent,
  definePlaceholder,
  manual,
  type Agent,
} from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/tests/support/postgres"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createAgentStore } from "../db/store"
import type { Registry } from "../registry"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import type { ApiError, StoreResponse } from "./api-types"
import { startServer, type HttpServer } from "./server"

const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
  PUBLIC_ORIGIN: "https://agents.example.com",
})

const digest: Agent = defineAgent({
  id: "digest",
  description: "An agent with a store.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [manual()],
  tools: [],
  limits: { maxTurns: 2 },
  title: () => "Digest",
  prompt: () => "Go.",
})
const placeholder = definePlaceholder({
  id: "later",
  description: "A placeholder.",
  order: 1,
})
const agents = [digest]
const registry: Registry = {
  list: () => [...agents, placeholder],
  agents: () => agents,
  get: (id) => [...agents, placeholder].find((entry) => entry.id === id),
  getAgent: (id) => agents.find((agent) => agent.id === id),
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let base: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 4,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  server = startServer({
    config,
    deps: { registry, db, executor },
    staticDir: "/nonexistent",
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server.stop()
  await executor.close()
  await db.close()
  await postgres.stop()
})

describe("GET /api/agents/:id/store", () => {
  test("answers an empty list for an agent with no keys", async () => {
    const response = await fetch(`${base}/api/agents/digest/store`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ entries: [] })
  })

  test("returns keys, values and update times of that agent only", async () => {
    const store = createAgentStore(db, "digest")
    await store.set("seen", ["a"])
    await store.set("last-mail", "2026-01-02")
    await createAgentStore(db, "other").set("secret", "no")
    const response = await fetch(`${base}/api/agents/digest/store`)
    const body = (await response.json()) as StoreResponse
    expect(body.entries.map((entry) => entry.key)).toEqual([
      "last-mail",
      "seen",
    ])
    expect(body.entries[1]?.value).toEqual(["a"])
    expect(body.entries[0]?.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  test("answers 404 for an unknown agent", async () => {
    const response = await fetch(`${base}/api/agents/nope/store`)
    expect(response.status).toBe(404)
    expect(((await response.json()) as ApiError).error.code).toBe("not_found")
  })

  test("answers an empty list for a placeholder", async () => {
    const response = await fetch(`${base}/api/agents/later/store`)
    expect(await response.json()).toEqual({ entries: [] })
  })
})
