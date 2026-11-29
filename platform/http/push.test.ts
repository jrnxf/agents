import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"

import { loadConfig } from "@/platform/config"
import type { Registry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/tests/support/postgres"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { listPushSubscriptions } from "../db/push"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import type {
  ApiError,
  PushKeyResponse,
  PushSubscribeResponse,
  PushUnsubscribeResponse,
} from "./api-types"
import { startServer, type HttpServer } from "./server"

const baseEnv = {
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
  PUBLIC_ORIGIN: "https://agents.example.com",
}
const withPush = loadConfig({
  ...baseEnv,
  VAPID_PUBLIC_KEY: "public-key-value",
  VAPID_PRIVATE_KEY: "private-key-value",
  VAPID_SUBJECT: "mailto:owner@example.com",
})
const withoutPush = loadConfig(baseEnv)

const registry: Registry = {
  list: () => [],
  agents: () => [],
  get: () => undefined,
  getAgent: () => undefined,
  source: () => undefined,
}

let postgres: TestPostgres
let db: Db
let executor: Executor
let on: HttpServer
let off: HttpServer

function start(config: typeof withPush) {
  return startServer({
    config,
    deps: { registry, db, executor },
    staticDir: "/nonexistent",
    port: 0,
    hostname: "127.0.0.1",
  })
}

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 1,
    log: () => undefined,
    runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
  })
  on = start(withPush)
  off = start(withoutPush)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await on.stop()
  await off.stop()
  await executor.close()
  await db.close()
  await postgres.stop()
})

beforeEach(async () => {
  await db.query("DELETE FROM push_subscriptions")
})

const subscription = {
  endpoint: "https://push.example.com/send/abc",
  keys: { p256dh: "p256dh-value", auth: "auth-value" },
}

function call(
  server: HttpServer,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method,
    headers: {
      origin: `http://127.0.0.1:${server.port}`,
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

describe("GET /api/push/key", () => {
  test("gives the public key and never the private key", async () => {
    const response = await call(on, "GET", "/api/push/key")
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(JSON.parse(text) as PushKeyResponse).toEqual({
      publicKey: "public-key-value",
    })
    expect(text).not.toContain("private-key-value")
  })

  test("gives null when push is off", async () => {
    const response = await call(off, "GET", "/api/push/key")
    expect(response.status).toBe(200)
    expect((await response.json()) as PushKeyResponse).toEqual({
      publicKey: null,
    })
  })
})

describe("POST /api/push/subscriptions", () => {
  test("stores a subscription, and the same endpoint again keeps one row", async () => {
    const first = await call(
      on,
      "POST",
      "/api/push/subscriptions",
      subscription
    )
    expect(first.status).toBe(201)
    expect((await first.json()) as PushSubscribeResponse).toEqual({
      subscribed: true,
    })
    const again = {
      ...subscription,
      keys: { p256dh: "new-p256dh", auth: "new-auth" },
    }
    await call(on, "POST", "/api/push/subscriptions", again)
    expect(await listPushSubscriptions(db)).toEqual([again])
  })

  test("accepts the JSON of PushSubscription.toJSON, with extra fields", async () => {
    const response = await call(on, "POST", "/api/push/subscriptions", {
      ...subscription,
      expirationTime: null,
    })
    expect(response.status).toBe(201)
  })

  test.each([
    ["no endpoint", { keys: subscription.keys }],
    [
      "an http endpoint",
      { ...subscription, endpoint: "http://a.example.com/" },
    ],
    ["no keys", { endpoint: subscription.endpoint }],
    ["an empty key", { ...subscription, keys: { p256dh: "", auth: "a" } }],
  ])("rejects %s with 400", async (_name, body) => {
    const response = await call(on, "POST", "/api/push/subscriptions", body)
    expect(response.status).toBe(400)
    expect(await listPushSubscriptions(db)).toEqual([])
  })

  test("answers 503 and stores nothing when push is off", async () => {
    const response = await call(
      off,
      "POST",
      "/api/push/subscriptions",
      subscription
    )
    expect(response.status).toBe(503)
    const body = (await response.json()) as ApiError
    expect(body.error.code).toBe("unavailable")
    expect(body.error.message).toContain("VAPID")
    expect(await listPushSubscriptions(db)).toEqual([])
  })

  test("a foreign Origin gets 403", async () => {
    const response = await call(
      on,
      "POST",
      "/api/push/subscriptions",
      subscription,
      { origin: "https://evil.example.net" }
    )
    expect(response.status).toBe(403)
  })
})

describe("DELETE /api/push/subscriptions", () => {
  test("removes a subscription by its endpoint", async () => {
    await call(on, "POST", "/api/push/subscriptions", subscription)
    const response = await call(on, "DELETE", "/api/push/subscriptions", {
      endpoint: subscription.endpoint,
    })
    expect(response.status).toBe(200)
    expect((await response.json()) as PushUnsubscribeResponse).toEqual({
      removed: true,
    })
    expect(await listPushSubscriptions(db)).toEqual([])
  })

  test("an unknown endpoint gives removed: false", async () => {
    const response = await call(on, "DELETE", "/api/push/subscriptions", {
      endpoint: "https://push.example.com/send/none",
    })
    expect(response.status).toBe(200)
    expect((await response.json()) as PushUnsubscribeResponse).toEqual({
      removed: false,
    })
  })

  test("a body with no endpoint gets 400", async () => {
    const response = await call(on, "DELETE", "/api/push/subscriptions", {})
    expect(response.status).toBe(400)
  })
})
