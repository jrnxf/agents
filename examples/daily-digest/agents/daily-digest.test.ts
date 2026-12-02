// The daily digest from the feed to the mail. A local feed server and a local
// SMTP server stand for the world. The platform runs as the service runs it,
// with a throwaway Postgres: a schedule slot makes a run, and the executor
// stores its result. Only the model is a script. It follows the prompt and
// calls the real tools, so the feed fetch, the mail and the store are real.
// What the script cannot show is whether a real model follows the prompt:
// start a run in the console for that.

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"

import type { Json, ToolContext } from "@jrnxf/agents/define"
import {
  decodedMail,
  POSTGRES_START_TIMEOUT_MS,
  smtpTestAuth,
  startPostgres,
  startSmtpServer,
  startTestPlatform,
  type ScriptTurn,
  type TestPlatform,
  type TestPostgres,
  type TestSmtpServer,
} from "@jrnxf/agents/testing"

import dailyDigest, { createDailyDigest } from "./daily-digest"
import {
  digestFoldLabel,
  digestKeys,
  digestPrompt,
  digestSentence,
  quietFoldLabel,
  quietSentence,
} from "./digest-prompt"
import { createMailSendTool } from "./tools/mail"

const context: ToolContext = {
  run: { id: "run-1" },
  agent: { id: "daily-digest" },
  toolCall: { id: "call-1" },
  store: { get: async () => null, set: async () => {} },
}

function toolOf(agent: typeof dailyDigest, name: string) {
  const tool = agent.tools.find((candidate) => candidate.name === name)
  if (!tool) throw new Error(`no tool ${name}`)
  return tool
}

describe("daily-digest network tools", () => {
  test("the default agent allows no private host", async () => {
    for (const name of ["rss.fetch", "web.fetch"]) {
      const tool = toolOf(dailyDigest, name)
      const input = tool.input.parse({ url: "http://127.0.0.1:9/feed" })
      await expect(tool.handler(input as never, context)).rejects.toThrow(
        /does not read private or loopback addresses/
      )
    }
  })

  test("allowHosts reaches both tools", async () => {
    const agent = createDailyDigest({ allowHosts: ["127.0.0.1"] })
    for (const name of ["rss.fetch", "web.fetch"]) {
      const tool = toolOf(agent, name)
      const input = tool.input.parse({ url: "http://127.0.0.1:9/feed" })
      // The guard lets the request through, so the port that nobody uses fails.
      await expect(tool.handler(input as never, context)).rejects.not.toThrow(
        /private or loopback/
      )
    }
  })
})

let postgres: TestPostgres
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

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : []
}

function valueOf(read: unknown): unknown {
  return typeof read === "object" && read !== null && "value" in read
    ? read.value
    : undefined
}

// A model that follows the prompt of the digest. It reads the store and the
// feeds, drops the seen ids, mails the rest, and writes the store. Its answer
// is the result of the run, which the platform checks against the schema.
async function followPrompt({ call }: ScriptTurn): Promise<Json> {
  const feeds = strings(
    valueOf(await call("kv.get", { key: digestKeys.feeds }))
  )
  const seen = strings(valueOf(await call("kv.get", { key: digestKeys.seen })))
  const fresh: { id: string; title: string; link: string }[] = []
  for (const url of feeds) {
    const feed = (await call("rss.fetch", { url })) as { items?: unknown[] }
    for (const item of feed.items ?? []) {
      const { id, title, link } = item as Record<string, string | undefined>
      if (id !== undefined && !seen.includes(id)) {
        if (!fresh.some((each) => each.id === id)) {
          fresh.push({ id, title: title ?? "", link: link ?? "" })
        }
      }
    }
  }
  if (fresh.length === 0) {
    return { sentence: quietSentence, foldLabel: quietFoldLabel }
  }
  await call("mail.send", {
    subject: "Digest for today",
    top: fresh.slice(0, 1).map((each) => ({
      title: each.title,
      link: each.link,
      why: "It is the first new item.",
    })),
    items: fresh.map((each) => ({
      title: each.title,
      link: each.link,
      summary: `A summary of ${each.title}.`,
    })),
  })
  await call("kv.set", {
    key: digestKeys.seen,
    value: [...seen, ...fresh.map((each) => each.id)],
  })
  await call("kv.set", {
    key: digestKeys.lastMail,
    value: new Date().toISOString(),
  })
  return { sentence: digestSentence(fresh.length), foldLabel: digestFoldLabel }
}

// Two schedule slots of the digest, on two mornings.
const firstSlot = "2026-11-28T07:00:00.000Z"
const nextSlot = "2026-11-29T07:00:00.000Z"

let platform: TestPlatform

async function stored(key: string): Promise<unknown> {
  return (await platform.store(agent.id).get(key))?.value
}

beforeEach(async () => {
  smtp.mails.length = 0
  feedItems = [
    { id: "post-1", title: "First post" },
    { id: "post-2", title: "Second post" },
  ]
  platform = await startTestPlatform({
    postgres,
    agents: [agent],
    model: followPrompt,
  })
  await platform.store(agent.id).set(digestKeys.feeds, [feedUrl])
})

afterEach(async () => {
  await platform.close()
})

describe("the daily-digest prompt", () => {
  test("with no feeds, the prompt asks for the fix command in backticks", () => {
    // The end card of the failed run offers the first code span to copy.
    const text = digestPrompt(null, new Date(firstSlot))
    expect(text).toContain(
      `\`agents store set daily-digest ${digestKeys.feeds} '["<feed URL>"]'\``
    )
    expect(text).toContain("give no result")
  })
})

describe("a schedule slot", () => {
  test("sends one mail with the new items and stores the ids and the time", async () => {
    const { outcome, run } = await platform.runSlot(agent.id, firstSlot)
    expect(outcome).toBe("started")
    expect(run).toMatchObject({
      number: 1,
      state: "succeeded",
      title: "Digest for 2026-11-28",
      resultSentence: "Digest sent, 2 items",
      foldLabel: "digest sent",
    })

    expect(smtp.mails).toHaveLength(1)
    const [sent] = smtp.mails
    expect(sent?.envelopeTo).toEqual(["owner@example.com"])
    expect(sent?.body).toContain("First post")
    expect(sent?.body).toContain("Second post")
    // The mail names the run and links to it.
    const text = decodedMail(sent?.raw ?? "")
    expect(text).toContain("daily-digest / run #1")
    expect(text).toContain(
      `Open the run: https://agents.example.com/runs/${run?.id}`
    )

    expect(await stored(digestKeys.seen)).toEqual(["post-1", "post-2"])
    const lastMail = await stored(digestKeys.lastMail)
    expect(typeof lastMail).toBe("string")
    expect(Number.isNaN(Date.parse(String(lastMail)))).toBe(false)
  })

  test("the same slot fired twice makes one run", async () => {
    await platform.runSlot(agent.id, firstSlot)
    const again = await platform.runSlot(agent.id, firstSlot)
    expect(again).toEqual({ outcome: "duplicate", run: null })
    expect(smtp.mails).toHaveLength(1)
  })

  test("the next slot with the same feed sends no item again", async () => {
    await platform.runSlot(agent.id, firstSlot)
    const store = platform.store(agent.id)
    const seen = await store.get(digestKeys.seen)
    const lastMail = await store.get(digestKeys.lastMail)

    const { run } = await platform.runSlot(agent.id, nextSlot)
    expect(run).toMatchObject({
      number: 2,
      state: "succeeded",
      resultSentence: quietSentence,
      foldLabel: quietFoldLabel,
    })
    expect(smtp.mails).toHaveLength(1)
    // A run with nothing to send writes nothing: each entry keeps its time.
    expect(await store.get(digestKeys.seen)).toEqual(seen)
    expect(await store.get(digestKeys.lastMail)).toEqual(lastMail)
  })

  test("the next slot sends only the items that are new", async () => {
    await platform.runSlot(agent.id, firstSlot)
    feedItems = [{ id: "post-3", title: "Third post" }, ...feedItems]

    const { run } = await platform.runSlot(agent.id, nextSlot)
    expect(run?.resultSentence).toBe("Digest sent, 1 items")
    expect(smtp.mails).toHaveLength(2)
    const body = smtp.mails[1]?.body ?? ""
    expect(body).toContain("Third post")
    expect(body).not.toContain("First post")
    expect(await stored(digestKeys.seen)).toEqual([
      "post-1",
      "post-2",
      "post-3",
    ])
  })
})
