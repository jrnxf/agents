// One real run of the daily digest on the API pool with the small model (spec
// 8, criterion 26). A local feed server and a local SMTP server stand for the
// world, and no real mail goes out. The run goes through the executor and the
// SDK runner, as in the service. It costs a few cents of API credit, so only
// `bun run test:live` runs it.
//
// The credential: ANTHROPIC_API_KEY. With none, the test skips, as the digest
// pays from the API credits only.

import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createDailyDigest } from "@/agents/daily-digest"
import { digestKeys } from "@/agents/digest-prompt"
import { createMailSendTool } from "@/agents/tools/mail"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun } from "@/platform/db/runs"
import { createAgentStore, listStore } from "@/platform/db/store"
import type { Registry } from "@/platform/registry"
import { createExecutor, type Executor } from "@/platform/runs/executor"
import { createSdkRunner } from "@/platform/runtime/sdk-runner"
import { PostgresSessionStore } from "@/platform/runtime/session-store"
import { startPostgres, type TestPostgres } from "@/platform/testing/postgres"
import {
  smtpTestAuth,
  startSmtpServer,
  type TestSmtpServer,
} from "@/platform/testing/smtp"
import { removeClaudeProject } from "./support"

const apiVariable = "ANTHROPIC_API_KEY"
const apiKey = process.env[apiVariable]
const hasKey = apiKey !== undefined && apiKey !== ""
const agentId = "daily-digest"

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-digest-")))
let postgres: TestPostgres | undefined
let db: Db | undefined
let smtp: TestSmtpServer | undefined
let feed: ReturnType<typeof Bun.serve> | undefined
let executor: Executor | undefined

afterAll(async () => {
  await executor?.close()
  await feed?.stop(true)
  await smtp?.stop()
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
  removeClaudeProject(dataDir, agentId)
})

const feedXml = `<?xml version="1.0"?>
<rss version="2.0"><channel>
<title>Example News</title><link>https://example.com/</link><description>News.</description>
<item><title>Tide tables change next week</title><link>https://example.com/posts/tides</link><guid isPermaLink="false">post-tides</guid><pubDate>Mon, 24 Nov 2025 08:30:00 GMT</pubDate></item>
<item><title>New ferry route opens</title><link>https://example.com/posts/ferry</link><guid isPermaLink="false">post-ferry</guid><pubDate>Tue, 25 Nov 2025 09:00:00 GMT</pubDate></item>
</channel></rss>`

test.skipIf(!hasKey)(
  "one real run sends one mail and gives the result sentence",
  async () => {
    if (!hasKey) return
    postgres = await startPostgres()
    await migrate(postgres.url)
    db = createDb(postgres.url)
    smtp = await startSmtpServer()
    feed = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(feedXml, {
          headers: { "content-type": "application/rss+xml" },
        }),
    })
    const mailServer = smtp
    const mail = createMailSendTool({
      insecure: true,
      publicOrigin: () => "https://agents.example.com",
      config: () => ({
        host: mailServer.host,
        port: mailServer.port,
        user: smtpTestAuth.user,
        password: smtpTestAuth.password,
        from: "agents@example.com",
        to: "owner@example.com",
      }),
    })
    // The small model and the monthly budget of the definition.
    const agent = createDailyDigest({ mail })
    const registry: Registry = {
      list: () => [agent],
      agents: () => [agent],
      get: (id) => (id === agent.id ? agent : undefined),
      getAgent: (id) => (id === agent.id ? agent : undefined),
      source: () => undefined,
    }
    await createAgentStore(db, agentId).set(digestKeys.feeds, [
      `http://127.0.0.1:${feed.port}/feed.xml`,
    ])

    executor = createExecutor({
      db,
      registry,
      liveRunLimit: 1,
      log: (line) => console.log(line),
      runner: createSdkRunner({
        sessionStore: new PostgresSessionStore(db),
        dataDir,
        credentials: { apiKey },
        sourceEnv: process.env,
      }),
    })
    const submitted = await executor.submit({
      agentId,
      trigger: { kind: "manual" },
    })
    await executor.idle()

    const run = await getRun(db, submitted.id)
    const stored = await listStore(db, agentId)
    console.log(
      JSON.stringify({
        state: run?.state,
        sentence: run?.resultSentence,
        foldLabel: run?.foldLabel,
        costUsd: run?.costUsd,
        mails: smtp.mails.length,
        keys: stored.map((entry) => entry.key),
      })
    )

    expect(run?.state).toBe("succeeded")
    expect(smtp.mails).toHaveLength(1)
    expect(smtp.mails[0]?.envelopeTo).toEqual(["owner@example.com"])
    expect(smtp.mails[0]?.raw).toContain("ferry")
    expect(run?.resultSentence).toBe("Digest sent, 2 items")
    expect(run?.foldLabel).toBe("digest sent")
    const seen = stored.find((entry) => entry.key === digestKeys.seen)
    expect(seen?.value).toEqual(
      expect.arrayContaining(["post-tides", "post-ferry"])
    )
  },
  300_000
)
