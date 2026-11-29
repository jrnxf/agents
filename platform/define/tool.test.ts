import { describe, expect, test } from "bun:test"
import { z } from "zod"

import { memoryStore } from "../tools/kv"
import { fromSdkName, toSdkName } from "./names"
import { defineTool, type ToolContext } from "./tool"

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

    const parsed = rssFetch.input.parse({ url: "https://example.com/feed" })
    expect(await rssFetch.handler(parsed, context)).toEqual({
      url: "https://example.com/feed",
      limit: 10,
    })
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
  test("maps to the SDK name and back, and round trips", () => {
    expect(toSdkName("mail.send")).toBe("mcp__mail__send")
    expect(toSdkName("my-server.get_item2")).toBe("mcp__my-server__get_item2")
    expect(fromSdkName("mcp__mail__send")).toBe("mail.send")
    expect(fromSdkName("mcp__my-server__get_item2")).toBe("my-server.get_item2")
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
})
