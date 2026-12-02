import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createAgentStore, listStore } from "../db/store"
import { defineAgent, manual, type ToolContext } from "../define"
import { createToolCaller, memoryLedger, prepareCall } from "../runtime/ledger"
import { createFetchTool, fetchPage } from "./fetch"
import { kv, kvLimits, memoryStore } from "./kv"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

function contextOf(agentId: string, store = createAgentStore(db, agentId)) {
  const context: ToolContext = {
    run: { id: "run-1" },
    agent: { id: agentId },
    toolCall: { id: "call-1" },
    store,
  }
  return context
}

describe("the store of an agent", () => {
  test("writes, reads and updates a value", async () => {
    const store = createAgentStore(db, "digest")
    expect(await store.get("seen")).toBeNull()
    await store.set("seen", ["a", "b"])
    const first = await store.get("seen")
    expect(first?.value).toEqual(["a", "b"])
    await store.set("seen", { count: 3 })
    const second = await store.get("seen")
    expect(second?.value).toEqual({ count: 3 })
    expect(second!.updatedAt.getTime()).toBeGreaterThanOrEqual(
      first!.updatedAt.getTime()
    )
  })

  test("keeps the keys of two agents apart", async () => {
    await createAgentStore(db, "one").set("shared", "from one")
    await createAgentStore(db, "two").set("shared", "from two")
    expect((await createAgentStore(db, "one").get("shared"))?.value).toBe(
      "from one"
    )
    expect((await listStore(db, "two")).map((entry) => entry.value)).toEqual([
      "from two",
    ])
  })
})

describe("kv tools", () => {
  test("kv.set then kv.get use the store of the agent of the run, and cannot reach another agent", async () => {
    const own = contextOf("kv-agent")
    await kv.set.handler({ key: "ids", value: ["x"] }, own)
    expect(await kv.get.handler({ key: "ids" }, own)).toMatchObject({
      found: true,
      value: ["x"],
    })
    expect(await kv.get.handler({ key: "none" }, own)).toEqual({
      found: false,
      value: null,
      updatedAt: null,
    })

    await kv.set.handler({ key: "k", value: "mine" }, contextOf("agent-a"))
    const other = contextOf("agent-b")
    expect(await kv.get.handler({ key: "k" }, other)).toMatchObject({
      found: false,
    })
    await kv.set.handler({ key: "k", value: "theirs" }, other)
    expect((await createAgentStore(db, "agent-a").get("k"))?.value).toBe("mine")
    // The input has no field that names an agent.
    expect(Object.keys(kv.get.input.shape)).toEqual(["key"])
    expect(Object.keys(kv.set.input.shape)).toEqual(["key", "value"])
  })

  test("reject a key or a value over the limit", () => {
    expect(kv.get.input.safeParse({ key: "" }).success).toBe(false)
    expect(
      kv.get.input.safeParse({ key: "k".repeat(kvLimits.keyChars + 1) }).success
    ).toBe(false)
    expect(
      kv.set.input.safeParse({
        key: "k",
        value: "v".repeat(kvLimits.valueBytes + 1),
      }).success
    ).toBe(false)
  })

  test("kv.set reconcile reports a write that took effect", async () => {
    const context = contextOf("reconcile")
    const input = { key: "t", value: "now" }
    expect(await kv.set.reconcile!({ ...context, input })).toBeNull()
    await kv.set.handler(input, context)
    expect(await kv.set.reconcile!({ ...context, input })).toEqual({
      stored: true,
    })
    await kv.set.handler({ key: "t", value: "later" }, context)
    expect(await kv.set.reconcile!({ ...context, input })).toBeNull()
  })

  test("reach the handler through the tool caller", async () => {
    const agent = defineAgent({
      id: "caller",
      description: "An agent for the store test.",
      model: "claude-haiku-5-5",
      pool: "api",
      budget: { usdPerMonth: 5, atBudget: "queue" },
      triggers: [manual()],
      tools: [kv.get, kv.set],
      policy: { "kv.set": "auto" },
      limits: { maxTurns: 2 },
      title: () => "Caller",
      prompt: () => "Go.",
    })
    const callTool = createToolCaller({
      ledger: memoryLedger(),
      run: { id: "run-caller" },
      agent: { id: agent.id },
      store: createAgentStore(db, agent.id),
    })
    const set = prepareCall(agent, kv.set, "toolu_1", {
      key: "n",
      value: 1,
    })
    if ("error" in set) throw new Error(set.error)
    expect((await callTool(set.call)).isError).toBe(false)
    const get = prepareCall(agent, kv.get, "toolu_2", { key: "n" })
    if ("error" in get) throw new Error(get.error)
    const result = await callTool(get.call)
    expect(JSON.parse(result.text)).toMatchObject({ found: true, value: 1 })
  })
})

describe("fetch tool", () => {
  const context = contextOf("fetcher", memoryStore())
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const path = new URL(request.url).pathname
      if (path === "/page") {
        return new Response("hello page", {
          headers: { "content-type": "text/plain" },
        })
      }
      if (path === "/missing") return new Response("nope", { status: 404 })
      if (path === "/big") return new Response("x".repeat(5000))
      if (path === "/slow") {
        await Bun.sleep(1000)
        return new Response("late")
      }
      return new Response("?", { status: 500 })
    },
  })
  afterAll(() => server.stop(true))
  const base = `http://127.0.0.1:${server.port}`
  // The test server is on the loopback address, so the tool must allow it.
  const local = { allowHosts: ["127.0.0.1"] }

  test("returns status, type and body", async () => {
    const result = await createFetchTool(local).handler(
      { url: `${base}/page` },
      context
    )
    expect(result).toEqual({
      status: 200,
      contentType: "text/plain",
      body: "hello page",
      truncated: false,
    })
  })

  test("returns a non-2xx status as a result", async () => {
    const result = await createFetchTool(local).handler(
      { url: `${base}/missing` },
      context
    )
    expect(result).toMatchObject({ status: 404, body: "nope" })
  })

  test("cuts a body at the size limit", async () => {
    const result = await createFetchTool({ ...local, maxBytes: 100 }).handler(
      { url: `${base}/big` },
      context
    )
    expect(result.body).toBe("x".repeat(100))
    expect(result.truncated).toBe(true)
  })

  test("fails a call that passes the time limit", async () => {
    const started = Date.now()
    await expect(
      createFetchTool({ ...local, timeoutMs: 100 }).handler(
        { url: `${base}/slow` },
        context
      )
    ).rejects.toThrow(/did not answer within/)
    expect(Date.now() - started).toBeLessThan(900)
  })

  test("accepts only http and https URLs", () => {
    const tool = createFetchTool()
    expect(tool.input.safeParse({ url: "file:///etc/passwd" }).success).toBe(
      false
    )
    expect(tool.input.safeParse({ url: "not a url" }).success).toBe(false)
    expect(tool.input.safeParse({ url: "https://example.com/a" }).success).toBe(
      true
    )
  })

  test("the default tool allows no host", async () => {
    await expect(
      fetchPage.handler({ url: `${base}/page` }, context)
    ).rejects.toThrow(/private or loopback/)
  })

  test("reads a host name that the agent allows", async () => {
    const tool = createFetchTool({
      fetch: async () => new Response("inside"),
      resolve: async () => ["192.168.1.20"],
      allowHosts: ["feeds.example.com"],
    })
    const result = await tool.handler(
      { url: "https://feeds.example.com/" },
      context
    )
    expect(result.body).toBe("inside")
  })

  test("refuses a redirect from an allowed host to a blocked one, and follows one to an allowed page", async () => {
    const redirectTo = (location: string) =>
      Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () => new Response(null, { status: 302, headers: { location } }),
      })
    const toBlocked = redirectTo("http://192.168.1.20/secret")
    const toAllowed = redirectTo(`${base}/page`)
    try {
      await expect(
        createFetchTool(local).handler(
          { url: `http://127.0.0.1:${toBlocked.port}/` },
          context
        )
      ).rejects.toThrow(/192\.168\.1\.20 resolves to 192\.168\.1\.20/)
      const result = await createFetchTool(local).handler(
        { url: `http://127.0.0.1:${toAllowed.port}/` },
        context
      )
      expect(result.body).toBe("hello page")
    } finally {
      await toBlocked.stop(true)
      await toAllowed.stop(true)
    }
  })

  test("keeps one time limit across redirects", async () => {
    let count = 0
    const tool = createFetchTool({
      timeoutMs: 150,
      resolve: async () => ["93.184.216.34"],
      fetch: async (_url, init) => {
        count += 1
        await Bun.sleep(100)
        init.signal.throwIfAborted()
        return new Response(null, {
          status: 302,
          headers: { location: `/hop-${count}` },
        })
      },
    })
    await expect(
      tool.handler({ url: "https://example.com/" }, context)
    ).rejects.toThrow(/did not answer within 150 ms/)
    expect(count).toBeLessThan(5)
  })
})
