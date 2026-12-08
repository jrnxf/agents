import { fromSdkName, toSdkName } from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"
import { z } from "zod"

import { defineTool } from "./tool"

describe("defineTool", () => {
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
        `Invalid tool name "${name}"`,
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
      }),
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
