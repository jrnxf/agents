// The pure helpers that both runners and the init check share. The module
// imports no SDK, so the fake runner can load it.

import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
} from "@/platform/define"

import {
  agentToolName,
  policyDecision,
  structuredOutputTool,
  toJsonObject,
} from "./policy"

const read = defineTool({
  name: "rss.fetch",
  description: "Reads a feed.",
  effect: "read",
  input: z.object({ url: z.string() }),
  handler: async () => "ok",
})
const send = defineTool({
  name: "mail.send",
  description: "Sends a mail.",
  effect: "write",
  input: z.object({ to: z.string() }),
  handler: async () => "sent",
})
const base: AgentDefinition = {
  id: "digest",
  description: "An agent for the tests",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [read, send],
  limits: { maxTurns: 3 },
  title: () => "Digest",
  prompt: () => "Go.",
}
const agent = defineAgent(base)

describe("policy helpers", () => {
  test("auto tools are allowed and ask tools are deferred", () => {
    expect(policyDecision(agent, "rss.fetch")).toEqual({ decision: "allow" })
    expect(policyDecision(agent, "mail.send")).toEqual({ decision: "defer" })
  })

  test("an SDK name maps to a tool of the agent, or to null", () => {
    expect(agentToolName(agent, "mcp__rss__fetch")).toBe("rss.fetch")
    expect(agentToolName(agent, "mcp__rss__other")).toBeNull()
    expect(agentToolName(agent, "Bash")).toBeNull()
  })

  test("the input of a tool becomes a JSON object, or an empty one", () => {
    expect(toJsonObject({ a: 1, b: undefined })).toEqual({ a: 1 })
    expect(toJsonObject(undefined)).toEqual({})
    expect(toJsonObject([1])).toEqual({})
    expect(toJsonObject("text")).toEqual({})
  })

  test("the structured output name is one constant", () => {
    expect(structuredOutputTool).toBe("StructuredOutput")
  })

  test("the module imports no SDK", () => {
    const source = readFileSync(join(import.meta.dir, "policy.ts"), "utf8")
    expect(source).not.toContain("@anthropic-ai/")
  })

  test("no other file defines these helpers again", () => {
    for (const file of [
      "options.ts",
      "fake-runner.ts",
      "init-check.ts",
      "map-events.ts",
    ]) {
      const source = readFileSync(join(import.meta.dir, file), "utf8")
      expect(source).not.toMatch(
        /^(export )?function (policyDecision|agentToolName|toJsonObject)\b/m
      )
      expect(source).not.toMatch(/^(export )?const structuredOutputTool\b/m)
    }
  })
})
