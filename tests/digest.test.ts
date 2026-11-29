// The daily digest end to end (spec 8, criterion 26): a schedule slot goes
// through handleSlot and the executor. A local feed server and a local SMTP
// server stand for the world. The model is a script that follows the prompt
// and calls the real tools through the ledger, so the feed fetch, the mail
// and the store are real. What the script cannot show is whether a real model
// follows the prompt. tests/live/digest.live.ts checks that once.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"

import { createDailyDigest } from "@/agents/daily-digest"
import {
  digestFoldLabel,
  digestKeys,
  digestPrompt,
  digestSentence,
  quietFoldLabel,
  quietSentence,
} from "@/agents/digest-prompt"
import { createMailSendTool } from "@/agents/tools/mail"
import { createAgentStore, listStore } from "@/platform/db/store"
import { createDb, type Db } from "@/platform/db/pool"
import { migrate } from "@/platform/db/migrate"
import { getRun, listRuns } from "@/platform/db/runs"
import {
  createToolCaller,
  memoryLedger,
  prepareCall,
} from "@/platform/runtime/ledger"
import {
  createEventChannel,
  streamOutcome,
  type RunHandle,
  type Runner,
  type StartRunInput,
} from "@/platform/runtime/runner"
import type { Json, ResultEvent } from "@/platform/runtime/events"
import type { Registry } from "@/platform/registry"
import { createExecutor } from "@/platform/runs/executor"
import { handleSlot } from "@/platform/triggers/schedule"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/tests/support/postgres"
import {
  decodedMail,
  smtpTestAuth,
  startSmtpServer,
  type TestSmtpServer,
} from "@/tests/support/smtp"

let postgres: TestPostgres
let db: Db
let smtp: TestSmtpServer
let feedServer: ReturnType<typeof Bun.serve>
let feedUrl: string

// The items that the feed server gives now.
let feedItems: { id: string; title: string }[] = []

function feedXml(): string {
  const items = feedItems
    .map(
      (item) =>
        `<item><title>${item.title}</title><link>https://example.com/${item.id}</link><guid isPermaLink="false">${item.id}</guid><pubDate>Mon, 24 Nov 2025 08:30:00 GMT</pubDate></item>`
    )
    .join("")
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Example News</title><link>https://example.com/</link><description>News.</description>${items}</channel></rss>`
}

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  smtp = await startSmtpServer()
  feedServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () =>
      new Response(feedXml(), {
        headers: { "content-type": "application/rss+xml" },
      }),
  })
  feedUrl = `http://127.0.0.1:${feedServer.port}/feed.xml`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await feedServer.stop(true)
  await smtp.stop()
  await db.close()
  await postgres.stop()
})

const mail = createMailSendTool({
  insecure: true,
  publicOrigin: () => "https://agents.example.com",
  config: () => ({
    host: smtp.host,
    port: smtp.port,
    user: smtpTestAuth.user,
    password: smtpTestAuth.password,
    from: "agents@example.com",
    to: "owner@example.com",
  }),
})
// The feed server of this test is on the loopback address.
const agent = createDailyDigest({ mail, allowHosts: ["127.0.0.1"] })

const registry: Registry = {
  list: () => [agent],
  agents: () => [agent],
  get: (id) => (id === agent.id ? agent : undefined),
  getAgent: (id) => (id === agent.id ? agent : undefined),
  source: () => undefined,
}

function asArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : []
}

// A model that follows the prompt of the digest. It reads the store and the
// feeds, drops the seen ids, mails the rest, and writes the store. Each call
// goes through the real tool and the ledger.
function scriptedModel(): Runner {
  const start = (input: StartRunInput): RunHandle => {
    const channel = createEventChannel<never>()
    const callTool = createToolCaller({
      ledger: input.ledger ?? memoryLedger(),
      run: input.run,
      agent: { id: input.agent.id },
      store: input.store,
    })
    let counter = 0
    const call = async (name: string, args: Record<string, unknown>) => {
      const tool = input.agent.tools.find((t) => t.name === name)
      if (tool === undefined) throw new Error(`no tool ${name}`)
      counter += 1
      const prepared = prepareCall(input.agent, tool, `toolu_${counter}`, args)
      if ("error" in prepared) throw new Error(prepared.error)
      const result = await callTool(prepared.call)
      if (result.failure !== null) throw new Error(result.failure)
      return JSON.parse(result.text) as Record<string, unknown>
    }

    const work = async (): Promise<ResultEvent> => {
      const feeds = asArray(
        (await call("kv.get", { key: digestKeys.feeds })).value
      )
      const seen = asArray(
        (await call("kv.get", { key: digestKeys.seen })).value
      )
      const fresh: { id: string; title: string; link: string }[] = []
      for (const url of feeds) {
        const feed = await call("rss.fetch", { url })
        const items = Array.isArray(feed.items) ? feed.items : []
        for (const item of items) {
          const { id, title, link } = item as Record<string, string | undefined>
          if (
            id !== undefined &&
            !seen.includes(id) &&
            !fresh.some((f) => f.id === id)
          ) {
            fresh.push({ id, title: title ?? "", link: link ?? "" })
          }
        }
      }
      let output: Json
      if (fresh.length === 0) {
        output = { sentence: quietSentence, foldLabel: quietFoldLabel }
      } else {
        await call("mail.send", {
          subject: "Digest for today",
          top: fresh.slice(0, 1).map((f) => ({
            title: f.title,
            link: f.link,
            why: "It is the first new item.",
          })),
          items: fresh.map((f) => ({
            title: f.title,
            link: f.link,
            summary: `A summary of ${f.title}.`,
          })),
        })
        await call("kv.set", {
          key: digestKeys.seen,
          value: [...seen, ...fresh.map((f) => f.id)],
        })
        await call("kv.set", {
          key: digestKeys.lastMail,
          value: new Date().toISOString(),
        })
        output = {
          sentence: digestSentence(fresh.length),
          foldLabel: digestFoldLabel,
        }
      }
      return resultEvent(output)
    }

    const outcome = work()
      .then((result) =>
        streamOutcome({
          sessionId: "scripted-session",
          mapperState: {
            nextSeq: 1,
            nextStep: 1,
            costBaselineUsd: 0,
            waitingTools: [],
          },
          undeliveredSteers: [],
          failure: null,
          interrupted: false,
          lastResult: result,
          deferred: [],
          thrown: null,
        })
      )
      .finally(() => channel.close())
    return {
      events: channel.iterable,
      outcome,
      steer: () => {
        throw new Error("The scripted model takes no steer.")
      },
      removeSteer: async () => "not_found",
      interrupt: async () => {},
    }
  }
  return { start, resume: start }
}

function resultEvent(structuredOutput: Json): ResultEvent {
  return {
    type: "result",
    status: "success",
    subtype: "success",
    stopReason: "end_turn",
    terminalReason: "completed",
    totalCostUsd: 0.001,
    costIsEstimate: true,
    usage: {
      inputTokens: 10,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    text: null,
    structuredOutput,
    errors: [],
  }
}

const slot1 = "2026-11-28T07:00:00.000Z"
const slot2 = "2026-11-29T07:00:00.000Z"

async function runSlot(ts: string) {
  const executor = createExecutor({
    db,
    runner: scriptedModel(),
    registry,
    liveRunLimit: 2,
    log: () => undefined,
  })
  const outcome = await handleSlot(
    {
      db,
      registry,
      submit: (input) => executor.submit(input),
      now: () => new Date(ts),
    },
    { agentId: "daily-digest", index: 0, _cron: { ts, backfilled: false } }
  )
  await executor.idle()
  await executor.close()
  const { runs } = await listRuns(db, "daily-digest", { limit: 1 })
  const run = runs[0]
  if (run === undefined) throw new Error("no run")
  return { outcome, run: (await getRun(db, run.id)) ?? run }
}

async function store() {
  return Object.fromEntries(
    (await listStore(db, "daily-digest")).map((e) => [e.key, e.value])
  )
}

beforeEach(async () => {
  await db.query("DELETE FROM agent_store WHERE agent_id = 'daily-digest'")
  await db.query("DELETE FROM schedule_slots WHERE agent_id = 'daily-digest'")
  await db.query("DELETE FROM runs WHERE agent_id = 'daily-digest'")
  smtp.mails.length = 0
  feedItems = [
    { id: "post-1", title: "First post" },
    { id: "post-2", title: "Second post" },
  ]
  await createAgentStore(db, "daily-digest").set(digestKeys.feeds, [feedUrl])
})

describe("the daily-digest definition", () => {
  test("has a daily schedule, a manual note, the API pool and a monthly budget", () => {
    expect(agent.pool).toBe("api")
    expect(agent.budget).toEqual({ usdPerMonth: 10, atBudget: "queue" })
    expect(agent.triggers.map((t) => t.kind)).toEqual(["schedule", "manual"])
    const [schedule, manualTrigger] = agent.triggers
    expect(schedule).toMatchObject({ cron: "0 7 * * *", timeZone: "Etc/UTC" })
    expect(manualTrigger).toMatchObject({ input: { required: false } })
    expect(agent.tools.map((t) => t.name)).toEqual([
      "rss.fetch",
      "web.fetch",
      "kv.get",
      "kv.set",
      "mail.send",
    ])
    expect(Object.values(agent.policy)).toEqual(Array(5).fill("auto"))
  })

  test("the prompt names the store keys and the optional note", () => {
    const text = digestPrompt("watch the sea news", new Date(slot1))
    for (const key of Object.values(digestKeys))
      expect(text).toContain(`"${key}"`)
    expect(text).toContain("watch the sea news")
    expect(digestPrompt(null, new Date(slot1))).not.toContain("note")
  })

  test("with no feeds, the prompt asks for the fix command in backticks", () => {
    // The end card of the failed run offers the first code span to copy.
    const text = digestPrompt(null, new Date(slot1))
    expect(text).toContain(
      `\`bun run store set daily-digest ${digestKeys.feeds} '["<feed URL>"]'\``
    )
    expect(text).toContain("give no result")
  })
})

describe("a slot", () => {
  test("sends one mail with the new items and stores the ids and the time", async () => {
    const { outcome, run } = await runSlot(slot1)
    expect(outcome).toBe("started")
    expect(run.state).toBe("succeeded")
    expect(run.resultSentence).toBe("Digest sent, 2 items")
    expect(run.foldLabel).toBe("digest sent")

    expect(smtp.mails).toHaveLength(1)
    const [sent] = smtp.mails
    expect(sent?.envelopeTo).toEqual(["owner@example.com"])
    expect(sent?.body).toContain("First post")
    expect(sent?.body).toContain("Second post")
    // The mail names the run and links to it.
    const text = decodedMail(sent?.raw ?? "")
    expect(text).toContain("daily-digest / run #1")
    expect(text).toContain(
      `Open the run: https://agents.example.com/runs/${run.id}`
    )

    const stored = await store()
    expect(stored[digestKeys.seen]).toEqual(["post-1", "post-2"])
    expect(typeof stored[digestKeys.lastMail]).toBe("string")
    expect(Number.isNaN(Date.parse(String(stored[digestKeys.lastMail])))).toBe(
      false
    )
  })

  test("a second run with the same feed sends no item again", async () => {
    await runSlot(slot1)
    expect(smtp.mails).toHaveLength(1)
    const before = await store()

    const second = await runSlot(slot2)
    expect(second.run.state).toBe("succeeded")
    expect(smtp.mails).toHaveLength(1)
    expect(second.run.resultSentence).toBe(quietSentence)
    expect(second.run.foldLabel).toBe(quietFoldLabel)
    // A run with nothing to send writes nothing.
    expect(await store()).toEqual(before)
  })

  test("a later run sends only the items that are new", async () => {
    await runSlot(slot1)
    feedItems = [{ id: "post-3", title: "Third post" }, ...feedItems]

    const second = await runSlot(slot2)
    expect(second.run.resultSentence).toBe("Digest sent, 1 items")
    expect(smtp.mails).toHaveLength(2)
    const body = smtp.mails[1]?.body ?? ""
    expect(body).toContain("Third post")
    expect(body).not.toContain("First post")
    expect((await store())[digestKeys.seen]).toEqual([
      "post-1",
      "post-2",
      "post-3",
    ])
  })
})
