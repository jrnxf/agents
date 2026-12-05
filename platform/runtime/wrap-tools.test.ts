import { afterEach, describe, expect, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { z } from "zod"

import {
  defineAgent,
  defineTool,
  manual,
  ToolError,
  toSdkName,
  type ToolContext,
} from "@/platform/define"

import { memoryLedger } from "./ledger"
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
    context.emit?.(`fetching ${input.url}\n`)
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

const kvCheck = defineTool({
  name: "kv.check",
  description: "A write that refuses its input.",
  effect: "write",
  input: z.object({}),
  handler: async () => {
    throw new ToolError("The text is not in the file.\nRead the file first.")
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
  tools: [rssFetch, mailSend, mailFail, kvGet, kvCheck, kvSet],
  policy: { "kv.set": "auto", "kv.check": "auto", "mail.fail": "auto" },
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
  const outputs: { toolUseId: string; text: string }[] = []
  const servers = wrapTools({
    agent,
    run,
    ledger: memoryLedger(),
    onToolFailure: (failure) => failures.push(failure),
    onToolOutput: (toolUseId, text) => outputs.push({ toolUseId, text }),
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
  async function callOn(
    client: Client,
    tool: string,
    args: Record<string, unknown>,
    toolUseId: string | null
  ) {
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
  async function call(
    name: string,
    args: Record<string, unknown>,
    toolUseId: string | null = "toolu_test_0001"
  ) {
    const [server, tool] = name.split(".") as [string, string]
    return callOn(await connect(server), tool, args, toolUseId)
  }
  return { servers, connect, call, callOn, failures, outputs }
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
      for (const tool of tools) {
        names.push(`mcp__${server}__${tool.name}`)
        // Every tool loads up front, never behind tool search.
        expect(tool._meta?.["anthropic/alwaysLoad"]).toBe(true)
      }
    }
    expect(names.sort()).toEqual(
      agent.tools.map((tool) => toSdkName(tool.name)).sort()
    )
  })

  // Bug: in a real run, the output of a command never reaches the run view.
  test("the output that a handler emits reaches the runner with the id of its call", async () => {
    const { call, outputs } = setup()
    await call("rss.fetch", { url: "https://example.com/feed" }, "toolu_out")
    expect(outputs).toEqual([
      { toolUseId: "toolu_out", text: "fetching https://example.com/feed\n" },
    ])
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
          store: expect.anything(),
          emit: expect.any(Function),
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

  test("a result that is not text goes to the model as JSON, and a handler with no result gives a short text", async () => {
    const { call } = setup()
    const result = await call("rss.fetch", { url: "https://example.com/a" })
    expect(result).toEqual({
      isError: false,
      text: JSON.stringify({ items: ["https://example.com/a has 5 items"] }),
    })
    const empty = await call("kv.set", { key: "seen", value: "1" })
    expect(empty.isError).toBe(false)
    expect(empty.text).not.toBe("")
  })

  test("without returnErrors, a handler error fails the run and the model gets no detail", async () => {
    const { call, failures } = setup()
    const result = await call("mail.fail", {}, "toolu_fail")
    expect(failures).toEqual([
      {
        toolName: "mail.fail",
        toolUseId: "toolu_fail",
        message: "SMTP refused the mail",
      },
    ])
    expect(result.isError).toBe(true)
    expect(result.text).not.toContain("SMTP")
  })

  test("with returnErrors, the model gets a short message with no stack", async () => {
    const { call, failures } = setup()
    const result = await call("kv.get", { key: "seen" })
    expect(result).toEqual({ isError: true, text: 'no key "seen"' })
    expect(failures).toEqual([])
  })

  // Bug: an edit whose text is not in the file stops the run, and a repeat of
  // the same call id stops it too.
  test("a ToolError goes to the model in full, and the run goes on", async () => {
    const { connect, callOn, failures } = setup()
    const kv = await connect("kv")
    const expected = {
      isError: true,
      text: "The text is not in the file.\nRead the file first.",
    }
    expect(await callOn(kv, "check", {}, "toolu_check")).toEqual(expected)
    // The same call id again gets the recorded result.
    expect(await callOn(kv, "check", {}, "toolu_check")).toEqual(expected)
    expect(failures).toEqual([])
  })

  test("a call without a tool_use_id fails the run before the handler runs", async () => {
    const { call, failures } = setup()
    const result = await call("mail.send", { subject: "a", reason: "b" }, null)
    expect(calls).toEqual([])
    expect(result.isError).toBe(true)
    expect(failures).toHaveLength(1)
    expect(failures[0]?.toolName).toBe("mail.send")
    expect(failures[0]?.message).toContain("tool_use_id")
  })
})
