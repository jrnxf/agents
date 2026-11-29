import { describe, expect, test } from "bun:test"
import { z } from "zod"

import { memoryStore } from "../tools/kv"
import { fromSdkName, toSdkName } from "./names"
import { defineTool, type AnyTool, type ToolContext } from "./tool"

const context: ToolContext = {
  run: { id: "run-1" },
  agent: { id: "daily-digest" },
  toolCall: { id: "call-1" },
  store: memoryStore(),
}

describe("defineTool", () => {
  test("defines a read tool and runs its handler with parsed input", async () => {
    const rssFetch = defineTool({
      name: "rss.fetch",
      description: "Fetch one feed.",
      effect: "read",
      input: z.object({ url: z.string(), limit: z.number().default(10) }),
      handler: async (input) => ({ url: input.url, limit: input.limit }),
    })

    expect(rssFetch.name).toBe("rss.fetch")
    expect(rssFetch.effect).toBe("read")
    expect(rssFetch.approval).toBeUndefined()
    expect(rssFetch.reconcile).toBeUndefined()
    expect(rssFetch.returnErrors).toBe(false)

    const parsed = rssFetch.input.parse({ url: "https://example.com/feed" })
    expect(await rssFetch.handler(parsed, context)).toEqual({
      url: "https://example.com/feed",
      limit: 10,
    })
  })

  test("defines a write tool with approval, reconcile and returnErrors", async () => {
    const mailSend = defineTool({
      name: "mail.send",
      description: "Send one mail to the owner.",
      effect: "write",
      input: z.object({ subject: z.string(), html: z.string() }),
      approval: (input) => ({
        question: "Send the digest mail?",
        effect: "Sends 1 mail to the owner. Nothing else changes.",
        fields: [{ label: "Subject", value: input.subject }],
      }),
      reconcile: ({ run, input }) => ({
        messageId: run.id,
        subject: input.subject,
      }),
      returnErrors: true,
      handler: async (input, { run }) => ({
        messageId: run.id,
        subject: input.subject,
      }),
    })

    expect(mailSend.returnErrors).toBe(true)
    const input = { subject: "Digest", html: "<p>Hi</p>" }
    expect(mailSend.approval?.(input)).toEqual({
      question: "Send the digest mail?",
      effect: "Sends 1 mail to the owner. Nothing else changes.",
      fields: [{ label: "Subject", value: "Digest" }],
    })
    expect(await mailSend.reconcile?.({ ...context, input })).toEqual({
      messageId: "run-1",
      subject: "Digest",
    })
    expect(await mailSend.handler(input, context)).toEqual({
      messageId: "run-1",
      subject: "Digest",
    })
  })

  test("returns a frozen value", () => {
    const tool = defineTool({
      name: "kv.get",
      description: "Read a key.",
      effect: "read",
      input: z.object({ key: z.string() }),
      handler: () => null,
    })
    expect(Object.isFrozen(tool)).toBe(true)
  })

  test("types the handler input from the schema", () => {
    defineTool({
      name: "kv.set",
      description: "Write a key.",
      effect: "write",
      input: z.object({ key: z.string(), count: z.number() }),
      approval: (input) => {
        const key: string = input.key
        return { question: key, effect: "Writes one key.", fields: [] }
      },
      handler: (input) => {
        const key: string = input.key
        const count: number = input.count
        // @ts-expect-error the input has no such field
        void input.missing
        return { key, count }
      },
    })
  })

  test("tools with different schemas fit one list", () => {
    const tools: readonly AnyTool[] = [
      defineTool({
        name: "a.one",
        description: "One.",
        effect: "read",
        input: z.object({ x: z.string() }),
        handler: (input) => input.x,
      }),
      defineTool({
        name: "a.two",
        description: "Two.",
        effect: "write",
        input: z.object({ y: z.number() }),
        handler: (input) => input.y,
      }),
    ]
    expect(tools.map((tool) => tool.name)).toEqual(["a.one", "a.two"])
  })

  test("rejects a bad name and names the tool", () => {
    const base = {
      description: "Bad.",
      effect: "read",
      input: z.object({}),
      handler: () => null,
    } as const
    const bad = [
      "nodot",
      "a.b.c",
      "Mail.send",
      "mail.Send",
      "mail.se__nd",
      "ma__il.send",
      "mail_.send",
      "mail.-send",
      ".send",
      "mail.",
      "mail.se nd",
      "mail.sénd",
      "",
      `${"a".repeat(30)}.${"b".repeat(30)}`,
    ]
    for (const name of bad) {
      expect(() => defineTool({ ...base, name })).toThrow(
        `Invalid tool name "${name}"`
      )
    }
  })

  test("accepts a name that maps to exactly 64 characters", () => {
    const name = `${"a".repeat(24)}.${"b".repeat(33)}`
    expect(toSdkName(name).length).toBe(64)
    expect(() =>
      defineTool({
        name,
        description: "Long.",
        effect: "read",
        input: z.object({}),
        handler: () => null,
      })
    ).not.toThrow()
  })
})

describe("tool names", () => {
  test("maps to the SDK name and back", () => {
    expect(toSdkName("mail.send")).toBe("mcp__mail__send")
    expect(toSdkName("my-server.get_item2")).toBe("mcp__my-server__get_item2")
    expect(fromSdkName("mcp__mail__send")).toBe("mail.send")
    expect(fromSdkName("mcp__my-server__get_item2")).toBe("my-server.get_item2")
  })

  test("round trips", () => {
    for (const name of ["a.b", "kv.get", "x-y.z_w", "s1.t2"] as const) {
      expect(fromSdkName(toSdkName(name))).toBe(name)
    }
  })

  test("fromSdkName rejects a name that is not one of ours", () => {
    expect(() => fromSdkName("Bash")).toThrow('"Bash"')
    expect(() => fromSdkName("mcp__only")).toThrow()
    expect(() => fromSdkName("mcp__a__b__c")).toThrow()
    expect(() => fromSdkName("mcp____b")).toThrow()
  })

  test("toSdkName rejects a bad name", () => {
    expect(() => toSdkName("nodot")).toThrow('"nodot"')
  })
})
