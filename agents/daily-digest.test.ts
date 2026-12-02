import { describe, expect, test } from "bun:test"

import type { ToolContext } from "@jrnxf/agents/define"

import dailyDigest, { createDailyDigest } from "./daily-digest"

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
