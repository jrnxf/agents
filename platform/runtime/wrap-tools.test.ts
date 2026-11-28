import { afterEach, describe, expect, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { z } from "zod"

import {
  defineAgent,
  defineTool,
  manual,
  toSdkName,
  type ToolContext,
} from "@/platform/define"

import { toolUseIdMetaKey, wrapTools, type ToolFailure } from "./wrap-tools"

type Call = { input: unknown; context: ToolContext }
const calls: Call[] = []

const rssFetch = defineTool({
  name: "rss.fetch",
  description: "Fetch one feed.",
  effect: "read",
  input: z.object({ url: z.string().trim(), limit: z.number().default(5) }),
  handler: async (input, context) => {
    calls.push({ input, context })
    return { items: [`${input.url} has ${input.limit} items`] }
  },
})

const mailSend = defineTool({
  name: "mail.send",
  description: "Send one mail.",
  effect: "write",
  input: z.object({ subject: z.string() }),
  handler: async (input, context) => {
    calls.push({ input, context })
    return "sent"
  },
})

const mailFail = defineTool({
  name: "mail.fail",
  description: "A write that fails.",
  effect: "write",
  input: z.object({}),
  handler: async () => {
    throw new Error("SMTP refused the mail\n    at send (mail.ts:1:1)")
  },
})

const kvGet = defineTool({
  name: "kv.get",
  description: "Read one key.",
  effect: "read",
  input: z.object({ key: z.string() }),
  returnErrors: true,
  handler: async ({ key }) => {
    const error = new Error(`no key "${key}"\nsecond line of detail`)
    throw error
  },
})

const kvSet = defineTool({
  name: "kv.set",
  description: "Write one key.",
  effect: "write",
  input: z.object({ key: z.string(), value: z.string() }),
  handler: async () => undefined,
})

const agent = defineAgent({
  id: "daily-digest",
  description: "Morning summary of feeds",
  model: "claude-haiku-5-5",
  pool: "plan",
  triggers: [manual({ input: { label: "Note", required: false } })],
  tools: [rssFetch, mailSend, mailFail, kvGet, kvSet],
  policy: { "kv.set": "auto", "mail.fail": "auto" },
  budget: { usdPerWeek: 5, atBudget: "ask" },
  limits: { maxTurns: 10 },
  title: () => "Digest",
  prompt: () => "Write the digest.",
})

const run = { id: "run-0001" }
const clients: Client[] = []

afterEach(async () => {
  calls.length = 0
  for (const client of clients.splice(0)) await client.close()
})

function setup() {
  const failures: ToolFailure[] = []
  const abortController = new AbortController()
  const servers = wrapTools({
    agent,
    run,
    abortController,
    onToolFailure: (failure) => failures.push(failure),
  })
  async function connect(server: string): Promise<Client> {
    const config = servers[server]
    if (!config) throw new Error(`no server ${server}`)
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await config.instance.connect(serverSide)
    const client = new Client({ name: "test", version: "1.0.0" })
    await client.connect(clientSide)
    clients.push(client)
    return client
  }
  // The CLI sends the tool_use_id of the model call in _meta (U1).
  async function call(
    name: string,
    args: Record<string, unknown>,
    toolUseId: string | null = "toolu_test_0001"
  ) {
    const [server, tool] = name.split(".") as [string, string]
    const client = await connect(server)
    const result = await client.callTool({
      name: tool,
      arguments: args,
      ...(toolUseId === null
        ? {}
        : { _meta: { [toolUseIdMetaKey]: toolUseId } }),
    })
    const content = result.content as { type: string; text: string }[]
    return {
      isError: result.isError === true,
      text: content.map((part) => part.text).join(""),
    }
  }
  return { servers, connect, call, failures, abortController }
}

describe("wrapTools", () => {
  test("one in-process server for each name prefix, with the SDK names of toSdkName", async () => {
    const { servers, connect } = setup()
    expect(Object.keys(servers).sort()).toEqual(["kv", "mail", "rss"])
    const names: string[] = []
    for (const [server, config] of Object.entries(servers)) {
      expect(config.type).toBe("sdk")
      expect(config.name).toBe(server)
      const { tools } = await (await connect(server)).listTools()
      for (const tool of tools) names.push(`mcp__${server}__${tool.name}`)
    }
    expect(names.sort()).toEqual(
      agent.tools.map((tool) => toSdkName(tool.name)).sort()
    )
  })

  test("the model sees a required reason on an ask tool, and none on an auto tool", async () => {
    const { connect } = setup()
    const mail = await (await connect("mail")).listTools()
    const send = mail.tools.find((tool) => tool.name === "send")
    expect(send?.inputSchema.required).toEqual(["subject", "reason"])
    expect(send?.inputSchema.properties).toHaveProperty("reason")
    const fail = mail.tools.find((tool) => tool.name === "fail")
    expect(fail?.inputSchema.properties).not.toHaveProperty("reason")
    const rss = await (await connect("rss")).listTools()
    expect(rss.tools[0]?.inputSchema.properties).not.toHaveProperty("reason")
    expect(rss.tools[0]?.description).toBe("Fetch one feed.")
  })

  test("every tool loads up front, never behind tool search", async () => {
    const { connect } = setup()
    const { tools } = await (await connect("rss")).listTools()
    expect(tools[0]?._meta?.["anthropic/alwaysLoad"]).toBe(true)
  })

  test("the handler gets its context with the tool_use_id from _meta", async () => {
    const { call } = setup()
    await call("rss.fetch", { url: "https://example.com/feed" }, "toolu_abc")
    expect(calls).toEqual([
      {
        input: { url: "https://example.com/feed", limit: 5 },
        context: {
          run: { id: "run-0001" },
          agent: { id: "daily-digest" },
          toolCall: { id: "toolu_abc" },
        },
      },
    ])
  })

  test("the wrapper removes the reason before the handler of an ask tool", async () => {
    const { call } = setup()
    const result = await call("mail.send", {
      subject: "Digest",
      reason: "The owner reads the digest each morning.",
    })
    expect(result).toEqual({ isError: false, text: "sent" })
    expect(calls[0]?.input).toEqual({ subject: "Digest" })
  })

  test("the wrapper parses the input with the schema of the tool", async () => {
    const { call } = setup()
    await call("rss.fetch", { url: "  https://example.com/feed  ", limit: 2 })
    expect(calls[0]?.input).toEqual({
      url: "https://example.com/feed",
      limit: 2,
    })
  })

  test("an ask call without a reason does not reach the handler", async () => {
    const { call, failures } = setup()
    const result = await call("mail.send", { subject: "Digest" })
    expect(result.isError).toBe(true)
    expect(calls).toEqual([])
    expect(failures).toEqual([])
  })

  test("a result that is not text goes to the model as JSON", async () => {
    const { call } = setup()
    const result = await call("rss.fetch", { url: "https://example.com/a" })
    expect(result).toEqual({
      isError: false,
      text: JSON.stringify({ items: ["https://example.com/a has 5 items"] }),
    })
  })

  test("a handler with no result gives the model a short text", async () => {
    const { call } = setup()
    const result = await call("kv.set", { key: "seen", value: "1" })
    expect(result.isError).toBe(false)
    expect(result.text).not.toBe("")
  })

  test("without returnErrors, a handler error fails the run and the model gets no detail", async () => {
    const { call, failures, abortController } = setup()
    const result = await call("mail.fail", {}, "toolu_fail")
    expect(failures).toEqual([
      {
        toolName: "mail.fail",
        toolUseId: "toolu_fail",
        message: "SMTP refused the mail",
      },
    ])
    expect(abortController.signal.aborted).toBe(true)
    expect(result.isError).toBe(true)
    expect(result.text).not.toContain("SMTP")
  })

  test("with returnErrors, the model gets a short message with no stack", async () => {
    const { call, failures, abortController } = setup()
    const result = await call("kv.get", { key: "seen" })
    expect(result).toEqual({ isError: true, text: 'no key "seen"' })
    expect(failures).toEqual([])
    expect(abortController.signal.aborted).toBe(false)
  })

  test("a call without a tool_use_id fails the run before the handler runs", async () => {
    const { call, failures, abortController } = setup()
    const result = await call("mail.send", { subject: "a", reason: "b" }, null)
    expect(calls).toEqual([])
    expect(result.isError).toBe(true)
    expect(failures).toHaveLength(1)
    expect(failures[0]?.toolName).toBe("mail.send")
    expect(failures[0]?.message).toContain("tool_use_id")
    expect(abortController.signal.aborted).toBe(true)
  })
})
