// The daily digest from the feed to the mail. A local feed server and a local
// SMTP server stand for the world. The model is a script that follows the
// prompt and calls the real tools through the ledger, so the feed fetch, the
// mail and the store are real. What the script cannot show is whether a real
// model follows the prompt: start a run in the console for that.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"

import type { ToolContext, ToolStore } from "@jrnxf/agents/define"
import {
  createToolCaller,
  decodedMail,
  memoryLedger,
  prepareCall,
  smtpTestAuth,
  startSmtpServer,
  type TestSmtpServer,
} from "@jrnxf/agents/testing"
import { memoryStore } from "@jrnxf/agents/tools"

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
})

afterAll(async () => {
  await feedServer.stop(true)
  await smtp.stop()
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

function asArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : []
}

// One run of a model that follows the prompt of the digest. It reads the
// store and the feeds, drops the seen ids, mails the rest, and writes the
// store. Each call goes through the real tool and the ledger. It returns the
// result of the run, checked against the result schema of the agent.
async function runDigest(store: ToolStore, runNumber: number) {
  const callTool = createToolCaller({
    ledger: memoryLedger(),
    run: { id: `run-${runNumber}`, number: runNumber },
    agent: { id: agent.id },
    store,
  })
  let counter = 0
  const call = async (name: string, args: Record<string, unknown>) => {
    const tool = agent.tools.find((t) => t.name === name)
    if (tool === undefined) throw new Error(`no tool ${name}`)
    counter += 1
    const prepared = prepareCall(agent, tool, `toolu_${counter}`, args)
    if ("error" in prepared) throw new Error(prepared.error)
    const result = await callTool(prepared.call)
    if (result.failure !== null) throw new Error(result.failure)
    return JSON.parse(result.text) as Record<string, unknown>
  }

  const feeds = asArray((await call("kv.get", { key: digestKeys.feeds })).value)
  const seen = asArray((await call("kv.get", { key: digestKeys.seen })).value)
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
  if (fresh.length === 0) {
    return agent.result?.parse({
      sentence: quietSentence,
      foldLabel: quietFoldLabel,
    })
  }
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
  return agent.result?.parse({
    sentence: digestSentence(fresh.length),
    foldLabel: digestFoldLabel,
  })
}

let store: ToolStore

async function stored(key: string): Promise<unknown> {
  return (await store.get(key))?.value
}

beforeEach(async () => {
  smtp.mails.length = 0
  feedItems = [
    { id: "post-1", title: "First post" },
    { id: "post-2", title: "Second post" },
  ]
  store = memoryStore()
  await store.set(digestKeys.feeds, [feedUrl])
})

describe("the daily-digest prompt", () => {
  test("with no feeds, the prompt asks for the fix command in backticks", () => {
    // The end card of the failed run offers the first code span to copy.
    const text = digestPrompt(null, new Date("2026-11-28T07:00:00.000Z"))
    expect(text).toContain(
      `\`agents store set daily-digest ${digestKeys.feeds} '["<feed URL>"]'\``
    )
    expect(text).toContain("give no result")
  })
})

describe("a run", () => {
  test("sends one mail with the new items and stores the ids and the time", async () => {
    expect(await runDigest(store, 1)).toEqual({
      sentence: "Digest sent, 2 items",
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
      "Open the run: https://agents.example.com/runs/run-1"
    )

    expect(await stored(digestKeys.seen)).toEqual(["post-1", "post-2"])
    const lastMail = await stored(digestKeys.lastMail)
    expect(typeof lastMail).toBe("string")
    expect(Number.isNaN(Date.parse(String(lastMail)))).toBe(false)
  })

  test("a second run with the same feed sends no item again", async () => {
    await runDigest(store, 1)
    expect(smtp.mails).toHaveLength(1)
    const seen = await store.get(digestKeys.seen)
    const lastMail = await store.get(digestKeys.lastMail)

    expect(await runDigest(store, 2)).toEqual({
      sentence: quietSentence,
      foldLabel: quietFoldLabel,
    })
    expect(smtp.mails).toHaveLength(1)
    // A run with nothing to send writes nothing: each entry keeps its time.
    expect(await store.get(digestKeys.seen)).toEqual(seen)
    expect(await store.get(digestKeys.lastMail)).toEqual(lastMail)
  })

  test("a later run sends only the items that are new", async () => {
    await runDigest(store, 1)
    feedItems = [{ id: "post-3", title: "Third post" }, ...feedItems]

    await runDigest(store, 2)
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
