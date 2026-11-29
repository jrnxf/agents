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
import type {
  ApiError,
  StoreResponse,
  StoreSetRequest,
  StoreSetResponse,
} from "./api-types"
import { startServer, type HttpServer } from "./server"

const origin = "https://agents.example.com"
const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
  PUBLIC_ORIGIN: origin,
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

function write(
  method: "POST" | "DELETE",
  agentId: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<Response> {
  return fetch(`${base}/api/agents/${agentId}/store`, {
    method,
    headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
}

const set = (agentId: string, body: StoreSetRequest) =>
  write("POST", agentId, body)

async function errorOf(response: Response): Promise<ApiError["error"]> {
  return ((await response.json()) as ApiError).error
}

async function current(key: string) {
  const response = await fetch(`${base}/api/agents/digest/store`)
  const body = (await response.json()) as StoreResponse
  return body.entries.find((entry) => entry.key === key) ?? null
}

describe("POST /api/agents/:id/store", () => {
  test("adds a new key as the owner, and the list shows it", async () => {
    const response = await set("digest", {
      key: "feeds",
      value: ["https://example.com/feed.xml"],
      expectedUpdatedAt: null,
    })
    expect(response.status).toBe(200)
    const { entry } = (await response.json()) as StoreSetResponse
    expect(entry).toMatchObject({
      key: "feeds",
      value: ["https://example.com/feed.xml"],
      writtenBy: "owner",
    })
    expect(await current("feeds")).toEqual(entry)
  })

  test("replaces a value when the update time is the one the owner read", async () => {
    await createAgentStore(db, "digest").set("count", 1)
    const before = await current("count")
    expect(before?.writtenBy).toBe("agent")
    const response = await set("digest", {
      key: "count",
      value: 2,
      expectedUpdatedAt: before?.updatedAt ?? null,
    })
    expect(response.status).toBe(200)
    const { entry } = (await response.json()) as StoreSetResponse
    expect(entry.value).toBe(2)
    expect(entry.writtenBy).toBe("owner")
    expect(entry.updatedAt > (before?.updatedAt ?? "")).toBe(true)
  })

  test("a stale save gets 409 and keeps the newer value", async () => {
    await createAgentStore(db, "digest").set("seen", ["a"])
    const read = await current("seen")
    await createAgentStore(db, "digest").set("seen", ["a", "b"])
    const response = await set("digest", {
      key: "seen",
      value: [],
      expectedUpdatedAt: read?.updatedAt ?? null,
    })
    expect(response.status).toBe(409)
    expect(await errorOf(response)).toEqual({
      code: "conflict",
      message:
        'The key "seen" changed after you opened it. Your value is not saved.',
    })
    expect((await current("seen"))?.value).toEqual(["a", "b"])
  })

  test("a new key that another write added first gets 409", async () => {
    await createAgentStore(db, "digest").set("raced", 1)
    const response = await set("digest", {
      key: "raced",
      value: 2,
      expectedUpdatedAt: null,
    })
    expect(response.status).toBe(409)
    expect((await errorOf(response)).message).toBe(
      'The key "raced" already exists. Your value is not saved.'
    )
    expect((await current("raced"))?.value).toBe(1)
  })

  test("a save of a key that was deleted since gets 409", async () => {
    const response = await set("digest", {
      key: "gone",
      value: 1,
      expectedUpdatedAt: "2026-01-02T03:04:05.678Z",
    })
    expect(response.status).toBe(409)
    expect((await errorOf(response)).message).toBe(
      'The key "gone" was deleted after you opened it. Your value is not saved.'
    )
    expect(await current("gone")).toBeNull()
  })

  test("applies the same checks as the store command", async () => {
    const unknown = await set("nope", {
      key: "k",
      value: 1,
      expectedUpdatedAt: null,
    })
    expect(unknown.status).toBe(404)
    expect((await errorOf(unknown)).message).toBe('No agent with id "nope".')
    // The agent is checked before the body, as in the other store routes.
    const unknownBadBody = await write("POST", "nope", { key: "k" })
    expect(unknownBadBody.status).toBe(404)

    const longKey = await set("digest", {
      key: "k".repeat(201),
      value: 1,
      expectedUpdatedAt: null,
    })
    expect(longKey.status).toBe(400)
    expect((await errorOf(longKey)).message).toBe(
      "The key is longer than 200 characters."
    )

    const empty = await set("digest", {
      key: "",
      value: 1,
      expectedUpdatedAt: null,
    })
    expect((await errorOf(empty)).message).toBe("The key is empty.")

    const big = await set("digest", {
      key: "big",
      value: "x".repeat(64 * 1024),
      expectedUpdatedAt: null,
    })
    expect(big.status).toBe(413)
    expect((await errorOf(big)).message).toBe(
      "The value is larger than 65536 bytes."
    )
    expect(await current("big")).toBeNull()
  })

  test("a value at the size limit fits in the body", async () => {
    const response = await set("digest", {
      key: "full",
      value: "x".repeat(64 * 1024 - 2),
      expectedUpdatedAt: null,
    })
    expect(response.status).toBe(200)
  })

  test("a body with no value or an extra field gets 400", async () => {
    const missing = await write("POST", "digest", {
      key: "k",
      expectedUpdatedAt: null,
    })
    expect(missing.status).toBe(400)
    const extra = await write("POST", "digest", {
      key: "k",
      value: 1,
      expectedUpdatedAt: null,
      agentId: "other",
    })
    expect(extra.status).toBe(400)
  })

  test("a write from another origin gets 403 and stores nothing", async () => {
    const response = await write(
      "POST",
      "digest",
      { key: "evil", value: 1, expectedUpdatedAt: null },
      { origin: "https://evil.example.net" }
    )
    expect(response.status).toBe(403)
    expect(await current("evil")).toBeNull()
  })
})

describe("DELETE /api/agents/:id/store", () => {
  test("deletes a key when the update time is the one the owner read", async () => {
    await createAgentStore(db, "digest").set("old", 1)
    const read = await current("old")
    const response = await write("DELETE", "digest", {
      key: "old",
      expectedUpdatedAt: read?.updatedAt,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ key: "old" })
    expect(await current("old")).toBeNull()
  })

  test("a stale delete gets 409 and keeps the key", async () => {
    await createAgentStore(db, "digest").set("kept", 1)
    const read = await current("kept")
    await createAgentStore(db, "digest").set("kept", 2)
    const response = await write("DELETE", "digest", {
      key: "kept",
      expectedUpdatedAt: read?.updatedAt,
    })
    expect(response.status).toBe(409)
    expect((await errorOf(response)).message).toBe(
      'The key "kept" changed after you opened it. It is not deleted.'
    )
    expect((await current("kept"))?.value).toBe(2)
  })

  test("a key that is gone already counts as deleted", async () => {
    const response = await write("DELETE", "digest", {
      key: "never",
      expectedUpdatedAt: "2026-01-02T03:04:05.678Z",
    })
    expect(response.status).toBe(200)
  })

  test("an unknown agent gets 404, and a delete with no Origin gets 403", async () => {
    const unknown = await write("DELETE", "nope", {
      key: "k",
      expectedUpdatedAt: "2026-01-02T03:04:05.678Z",
    })
    expect(unknown.status).toBe(404)
    expect((await errorOf(unknown)).message).toBe('No agent with id "nope".')
    const noOrigin = await fetch(`${base}/api/agents/digest/store`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "k", expectedUpdatedAt: null }),
    })
    expect(noOrigin.status).toBe(403)
  })
})
