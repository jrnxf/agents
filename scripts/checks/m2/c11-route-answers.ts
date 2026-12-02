// Check C11 (M2 spec, risks W2 and W5): what the V1 webhook route answers to
// the requests that a public sender makes, and what each one costs.
//
//   1. A signed GitHub body that the input schema rejects (a check that
//      passed): which status, and does it leave a delivery row or a run?
//   2. A request whose Host is a public name, not PUBLIC_ORIGIN.
//   3. A form body, which is the other content type that GitHub offers.
//   4. A body over the limit of the route.
//   5. A flood of unsigned requests: time for each, rows left, memory.
//   6. A redelivery: GitHub sends the same delivery id again.
//
// Usage: bun run scripts/checks/m2/c11-route-answers.ts
//
// This is a check, not a test. It starts the real route with the fake runner
// and a throwaway Postgres cluster (platform/testing/postgres.ts), so it needs
// the PostgreSQL 17 binaries on PATH or in PG_BIN. It needs no network, no
// credential and no owner input, and it costs no tokens.

import { createHmac } from "node:crypto"

import { z } from "zod"

import { loadConfig } from "@/platform/config"
import { defineAgent, webhook, type Agent } from "@/platform/define"
import { migrate } from "@/platform/db/migrate"
import { createDb } from "@/platform/db/pool"
import { startServer } from "@/platform/http/server"
import type { Registry } from "@/platform/registry"
import { createExecutor } from "@/platform/runs/executor"
import { createFakeRunner } from "@/platform/runtime/fake-runner"
import { startPostgres } from "@/platform/testing/postgres"

const privateOrigin = "https://agents.example.com"
const publicHost = "hooks.example.net"
const secret = "check-secret-value"
const agentId = "ci-watcher"

// The filter that the earlier read proposed: the input schema accepts only a
// check that failed.
const failedCheck = z.object({
  action: z.literal("completed"),
  check_run: z.object({
    id: z.number(),
    name: z.string(),
    conclusion: z.literal("failure"),
  }),
})

const agent: Agent = defineAgent({
  id: agentId,
  description: "A webhook agent with the GitHub header names.",
  model: "claude-haiku-5-5",
  pool: "api",
  budget: { usdPerMonth: 5, atBudget: "queue" },
  triggers: [
    webhook({
      input: failedCheck,
      signatureHeader: "x-hub-signature-256",
      deliveryIdHeader: "x-github-delivery",
    }),
  ],
  tools: [],
  limits: { maxTurns: 3 },
  title: () => "Check",
  prompt: () => "Check.",
})

const registry: Registry = {
  list: () => [agent],
  agents: () => [agent],
  get: (id) => (id === agentId ? agent : undefined),
  getAgent: (id) => (id === agentId ? agent : undefined),
  source: () => undefined,
}

const config = loadConfig({
  DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/agents",
  PUBLIC_ORIGIN: privateOrigin,
  WEBHOOK_SECRET_CI_WATCHER: secret,
})

function sign(body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`
}

function checkRunBody(conclusion: string, padBytes = 0): string {
  return JSON.stringify({
    action: "completed",
    check_run: { id: 1, name: "check", conclusion },
    pad: "x".repeat(padBytes),
  })
}

const postgres = await startPostgres()
await migrate(postgres.url)
const db = createDb(postgres.url)
const executor = createExecutor({
  db,
  registry,
  liveRunLimit: 4,
  log: () => undefined,
  runner: createFakeRunner({ recordings: () => ({ start: "text" }) }),
})
const server = startServer({
  config,
  deps: { registry, db, executor },
  staticDir: "/nonexistent",
  port: 0,
})
const url = `http://127.0.0.1:${server.port}/hooks/${agentId}`

type Send = {
  body: string
  host?: string
  contentType?: string
  signature?: string | null
  delivery?: string
}

let counter = 0
async function send(options: Send): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = {
    "content-type": options.contentType ?? "application/json",
    host: options.host ?? new URL(privateOrigin).host,
    "x-github-event": "check_run",
    "x-github-delivery": options.delivery ?? `delivery-${++counter}`,
  }
  if (options.signature !== null) {
    headers["x-hub-signature-256"] = options.signature ?? sign(options.body)
  }
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: options.body,
  })
  return { status: response.status, text: await response.text() }
}

async function count(table: "runs" | "webhook_deliveries"): Promise<number> {
  const rows = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM ${table}`
  )
  return Number(rows[0]?.n)
}

const report: Record<string, unknown> = {}

try {
  // 1. Signed, and the schema rejects it.
  const rejected = await send({ body: checkRunBody("success") })
  report["1 signed body that the schema rejects"] = {
    status: rejected.status,
    body: rejected.text,
    deliveryRows: await count("webhook_deliveries"),
    runs: await count("runs"),
  }

  // 2. A public Host. Signed and valid in every other way.
  const failure = checkRunBody("failure")
  const foreignHost = await send({ body: failure, host: publicHost })
  report["2 valid delivery with a public Host"] = {
    status: foreignHost.status,
    body: foreignHost.text,
    runs: await count("runs"),
  }
  const foreignHostUnsigned = await send({
    body: failure,
    host: publicHost,
    signature: null,
  })
  report["2b unsigned request with a public Host"] = {
    status: foreignHostUnsigned.status,
  }

  // 3. A form body, signed.
  const form = `payload=${encodeURIComponent(failure)}`
  const formAnswer = await send({
    body: form,
    contentType: "application/x-www-form-urlencoded",
  })
  report["3 signed form body"] = { status: formAnswer.status }

  // 4. Over the limit of the route, unsigned.
  const overLimit = await send({
    body: checkRunBody("failure", 64 * 1024),
    signature: null,
  })
  report["4 unsigned body over 64 KiB"] = { status: overLimit.status }

  // 6. A valid delivery, then the same delivery id again.
  const first = await send({ body: failure, delivery: "same-id" })
  const again = await send({ body: failure, delivery: "same-id" })
  report["6 delivery, then its redelivery"] = {
    first: first.status,
    again: again.status,
    deliveryRows: await count("webhook_deliveries"),
    runs: await count("runs"),
  }

  // 5. The flood. Each body is just under the limit, so each request makes
  // the route read and hash the largest body that it accepts.
  const big = checkRunBody("failure", 63 * 1024)
  const rowsBefore = await count("webhook_deliveries")
  const memoryBefore = process.memoryUsage().rss
  for (const [label, parallel] of [
    ["serial", 1],
    ["50 at a time", 50],
  ] as const) {
    const total = 2000
    const statuses = new Map<number, number>()
    const started = performance.now()
    for (let done = 0; done < total; done += parallel) {
      const answers = await Promise.all(
        Array.from({ length: parallel }, () =>
          send({ body: big, signature: `sha256=${"0".repeat(64)}` })
        )
      )
      for (const answer of answers) {
        statuses.set(answer.status, (statuses.get(answer.status) ?? 0) + 1)
      }
    }
    const elapsed = performance.now() - started
    report[`5 flood of ${total} unsigned 63 KiB requests, ${label}`] = {
      statuses: Object.fromEntries(statuses),
      totalMs: Math.round(elapsed),
      msEach: Number((elapsed / total).toFixed(3)),
      requestsPerSecond: Math.round((total / elapsed) * 1000),
    }
  }
  report["5 after the flood"] = {
    newDeliveryRows: (await count("webhook_deliveries")) - rowsBefore,
    rssGrowthMiB: Number(
      ((process.memoryUsage().rss - memoryBefore) / 1024 / 1024).toFixed(1)
    ),
  }

  // The cost of the signature check alone, for scale.
  const bytes = new TextEncoder().encode(big)
  const rounds = 5000
  const hashStart = performance.now()
  for (let index = 0; index < rounds; index++) {
    createHmac("sha256", secret).update(bytes).digest()
  }
  report["HMAC-SHA256 of one 63 KiB body"] = {
    msEach: Number(((performance.now() - hashStart) / rounds).toFixed(4)),
  }

  console.log(JSON.stringify(report, null, 2))
} finally {
  await server.stop()
  await executor.close()
  await db.close()
  await postgres.stop()
}
