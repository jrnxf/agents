import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"
import { execFileSync } from "node:child_process"
import { generateKeyPairSync, randomBytes } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { Agent } from "node:https"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as webpush from "web-push"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { addPushSubscription, listPushSubscriptions } from "../db/push"
import { combineChannels, type NotificationChannel } from "./channel"
import { buildPayload, createWebPushChannel, maxPayloadBytes } from "./web-push"

// A local HTTPS push service. web-push sends only to https endpoints, so the
// mock needs a certificate. The test makes a throwaway one in a temp dir and
// deletes it at the end.
let postgres: TestPostgres
let db: Db
let tls: { cert: string; key: string }
let push: Bun.Server<undefined>
let base: string
let tempDir: string

type Seen = { path: string; headers: Headers; body: Uint8Array }
let seen: Seen[] = []

// The mock answers with the number at the end of the path.
function statusOf(path: string): number {
  const last = Number(path.split("/").pop())
  return Number.isInteger(last) && last >= 200 ? last : 201
}

const vapid = {
  ...webpush.generateVAPIDKeys(),
  subject: "mailto:owner@example.com",
}

// A real subscription key pair, so web-push can encrypt to it.
function keys() {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-65)
  return {
    p256dh: raw.toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  }
}

async function subscribe(status: number, name = "a") {
  const subscription = {
    endpoint: `${base}/push/${name}/${status}`,
    keys: keys(),
  }
  await addPushSubscription(db, subscription)
  return subscription
}

function channel(log: (line: string) => void = () => undefined) {
  return createWebPushChannel({
    db,
    vapid,
    // The mock has a self-signed certificate.
    agent: new Agent({ ca: tls.cert }),
    log,
  })
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "push-test-"))
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "ec", "-pkeyopt"],
      ...["ec_paramgen_curve:prime256v1", "-nodes", "-days", "1"],
      ...["-subj", "/CN=localhost"],
      ...["-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"],
      ...["-keyout", join(tempDir, "k.pem"), "-out", join(tempDir, "c.pem")],
    ],
    { stdio: "ignore" }
  )
  tls = {
    cert: readFileSync(join(tempDir, "c.pem"), "utf8"),
    key: readFileSync(join(tempDir, "k.pem"), "utf8"),
  }
  push = Bun.serve({
    port: 0,
    hostname: "localhost",
    tls,
    async fetch(request) {
      const path = new URL(request.url).pathname
      seen.push({
        path,
        headers: request.headers,
        body: new Uint8Array(await request.arrayBuffer()),
      })
      return new Response(null, { status: statusOf(path) })
    },
  })
  base = `https://localhost:${push.port}`
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await push?.stop(true)
  await db?.close()
  await postgres?.stop()
  rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(async () => {
  seen = []
  await db.query("DELETE FROM push_subscriptions")
})

describe("the Web Push channel", () => {
  test("sends an encrypted payload with the VAPID header to a subscription", async () => {
    await subscribe(201)
    await channel().send({
      title: "Approval needed",
      body: "digest asks: send the mail?",
      url: "/runs/1/approval",
    })
    expect(seen).toHaveLength(1)
    const request = seen[0]
    expect(request?.headers.get("content-encoding")).toBe("aes128gcm")
    expect(request?.headers.get("authorization")).toMatch(/^vapid t=/)
    expect(request?.headers.get("authorization")).toContain(
      `k=${vapid.publicKey}`
    )
    expect(request?.body.length).toBeGreaterThan(0)
    expect(request?.body.length).toBeLessThanOrEqual(4096)
    expect(Buffer.from(request?.body ?? []).toString("utf8")).not.toContain(
      "Approval needed"
    )
  })

  test("sends to every subscription, and keeps each payload at 4 KB or less for a long text", async () => {
    await subscribe(201, "a")
    await subscribe(201, "b")
    await channel().send({
      title: "t".repeat(10_000),
      body: "é".repeat(10_000),
      url: "/runs/1",
    })
    expect(seen.map((request) => request.path).sort()).toEqual([
      "/push/a/201",
      "/push/b/201",
    ])
    for (const request of seen) {
      expect(request.body.length).toBeLessThanOrEqual(4096)
    }
    expect(maxPayloadBytes).toBeLessThanOrEqual(4096)
  })

  // The host test (2026-12-04): a removed subscription and a send to no
  // subscription left no line, so every alert was lost with no trace.
  test.each([404, 410])(
    "deletes a subscription on %i, with one log line and no endpoint path or key",
    async (status) => {
      const gone = await subscribe(status, "gone")
      const keep = await subscribe(201, "keep")
      const lines: string[] = []
      await channel((line) => lines.push(line)).send({
        title: "t",
        body: "b",
        url: "/",
      })
      expect(await listPushSubscriptions(db)).toEqual([keep])
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain(String(status))
      expect(lines[0]).not.toContain("/push/gone")
      expect(lines[0]).not.toContain(gone.keys.auth)
    }
  )

  test("a send with no subscription logs the lost notification", async () => {
    const lines: string[] = []
    await channel((line) => lines.push(line)).send({
      title: "Run failed: CI",
      body: "b",
      url: "/",
    })
    expect(seen).toHaveLength(0)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain("Run failed: CI")
  })

  test("keeps a subscription on another failure and logs no key", async () => {
    const failing = await subscribe(500, "down")
    const lines: string[] = []
    await channel((line) => lines.push(line)).send({
      title: "t",
      body: "b",
      url: "/",
    })
    expect(await listPushSubscriptions(db)).toEqual([failing])
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain(failing.keys.auth)
  })
})

describe("buildPayload", () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length

  test.each([
    ["newlines", "\n"],
    ["emoji", "😀"],
  ])("a long body of %s fits, and the URL stays whole", (_name, unit) => {
    const url = "/approve/run-1"
    const payload = buildPayload({
      title: "Approval needed: digest",
      body: unit.repeat(20_000),
      url,
    })
    expect(bytes(payload)).toBeLessThanOrEqual(maxPayloadBytes)
    const parsed = JSON.parse(payload) as { title: string; url: string }
    expect(parsed.url).toBe(url)
    expect(parsed.title).toBe("Approval needed: digest")
  })

  test("the title gives way after the body, and the URL stays whole", () => {
    const payload = buildPayload({
      title: "\n".repeat(20_000),
      body: "b".repeat(20_000),
      url: "/runs/1",
    })
    expect(bytes(payload)).toBeLessThanOrEqual(maxPayloadBytes)
    const parsed = JSON.parse(payload) as { body: string; url: string }
    expect(parsed.body).toBe("")
    expect(parsed.url).toBe("/runs/1")
  })

  test("a short text stays whole", () => {
    const notification = { title: "t", body: 'b\n"q"', url: "/" }
    expect(JSON.parse(buildPayload(notification))).toEqual(notification)
  })

  test("a URL that cannot fit throws", () => {
    expect(() =>
      buildPayload({ title: "t", body: "b", url: `/${"u".repeat(5000)}` })
    ).toThrow("URL")
  })

  test("a 200 KB mixed question is cut to the bound", () => {
    const payload = buildPayload({
      title: "Approval needed: digest",
      body: "wörd 😀 \n".repeat(25_000),
      url: "/approve/run-1",
    })
    expect(bytes(payload)).toBeLessThanOrEqual(maxPayloadBytes)
  })
})

describe("combineChannels", () => {
  test("a failing channel does not stop the other", async () => {
    const sent: string[] = []
    const good: NotificationChannel = {
      name: "good",
      send: (n) => {
        sent.push(n.title)
        return Promise.resolve()
      },
    }
    const bad: NotificationChannel = {
      name: "bad",
      send: () => Promise.reject(new Error("down")),
    }
    const lines: string[] = []
    await combineChannels([bad, good], (line) => lines.push(line)).send({
      title: "t",
      body: "b",
      url: "/",
    })
    expect(sent).toEqual(["t"])
    expect(lines).toEqual(["The bad channel failed: down"])
  })
})
