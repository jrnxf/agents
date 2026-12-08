import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

import { checkInitSkills, checkInitTools } from "./init-check"
import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
} from "@/platform/define"

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"

const fixtureDir = join(import.meta.dir, "..", "..", "tests", "fixtures", "sdk")

// The tools of the first system:init message of a recording.
function initTools(name: string): string[] {
  for (const line of readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((text) => text.trim() !== "")) {
    const message = JSON.parse(line) as SDKMessage
    if (message.type === "system" && message.subtype === "init") {
      return message.tools
    }
  }
  throw new Error(`no system:init in ${name}`)
}

function tool(name: `${string}.${string}`) {
  return defineTool({
    name,
    description: `The tool ${name}.`,
    effect: "read",
    input: z.object({}),
    handler: async () => "done",
  })
}

// The tools of the recordings (scripts/record-sdk.ts).
const demoTools = [
  tool("demo.add_event"),
  tool("demo.read_note"),
  tool("demo.save_note"),
  tool("demo.send_mail"),
]

const base: AgentDefinition = {
  id: "demo-agent",
  description: "An agent for the tests",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: demoTools,
  limits: { maxTurns: 5 },
  title: () => "Demo",
  prompt: () => "Do the demo.",
}

describe("checkInitTools", () => {
  test("the recorded init matches the agent, with tools or with none", () => {
    expect(checkInitTools(defineAgent(base), initTools("tool-call"))).toEqual({
      ok: true,
    })
    const bare = defineAgent({ ...base, tools: [] })
    expect(checkInitTools(bare, initTools("text"))).toEqual({ ok: true })
  })

  test("the recorded init of a structured result matches an agent with a result", () => {
    const agent = defineAgent({
      ...base,
      tools: [],
      result: z.object({ sentence: z.string() }),
    })
    expect(checkInitTools(agent, initTools("structured-output"))).toEqual({
      ok: true,
    })
  })

  test("the order of the tools does not matter", () => {
    const tools = initTools("tool-call").toReversed()
    expect(checkInitTools(defineAgent(base), tools).ok).toBe(true)
  })

  test("a mismatch names the missing and the extra tools", () => {
    const agent = defineAgent({
      ...base,
      tools: [...demoTools, tool("kv.get")],
    })
    const tools = [...initTools("tool-call"), "Bash", "Read"]
    const check = checkInitTools(agent, tools)
    expect(check).toEqual({
      ok: false,
      missing: ["mcp__kv__get"],
      extra: ["Bash", "Read"],
      message: expect.stringContaining("mcp__kv__get"),
    })
    if (check.ok) throw new Error("expected a mismatch")
    expect(check.message).toContain("Bash")
    expect(check.message).toContain("Read")
  })

  test("StructuredOutput is extra for an agent with no result", () => {
    const agent = defineAgent({ ...base, tools: [] })
    expect(checkInitTools(agent, initTools("structured-output"))).toEqual({
      ok: false,
      missing: [],
      extra: ["StructuredOutput"],
      message: expect.stringContaining("StructuredOutput"),
    })
  })

  test("a missing StructuredOutput fails an agent with a result", () => {
    const agent = defineAgent({
      ...base,
      tools: [],
      result: z.object({ sentence: z.string() }),
    })
    const check = checkInitTools(agent, initTools("text"))
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.missing).toEqual(["StructuredOutput"])
  })
})

describe("checkInitSkills", () => {
  const plugins = [{ name: "shared", path: "/work/.agent-skills" }]

  // Bug: after a `claude` update the plugin does not load, and runs go on
  // with no skills and no signal.
  test("an init frame with a missing shared: skill fails, and names it", () => {
    const agent = defineAgent(base)
    const plugin = {
      path: "/work/.agent-skills",
      skills: ["tdd", "debug"],
      listed: ["shared:tdd", "shared:debug"],
    }
    expect(
      checkInitSkills(agent, plugin, {
        skills: ["tdd", "debug", "shared:tdd", "shared:debug"],
        plugins,
      }),
    ).toEqual({ ok: true })
    // A repository skill of the same name is not the skill of the plugin.
    const check = checkInitSkills(agent, plugin, {
      skills: ["tdd", "debug", "shared:tdd"],
      plugins,
    })
    expect(check).toEqual({
      ok: false,
      missing: ["shared:debug"],
      extra: [],
      message: expect.stringContaining("shared:debug"),
    })
  })

  // Bug: a set of only `user-invocable: false` skills lists no name in the
  // init frame, so a plugin that did not load passed the check.
  test("an init frame with no plugin shared at the folder fails, even when it lists no skill", () => {
    const agent = defineAgent(base)
    const plugin = {
      path: "/work/.agent-skills",
      skills: ["helper"],
      listed: [],
    }
    expect(checkInitSkills(agent, plugin, { skills: [], plugins })).toEqual({
      ok: true,
    })
    const check = checkInitSkills(agent, plugin, { skills: [], plugins: [] })
    expect(check.ok).toBe(false)
    if (!check.ok) expect(check.message).toContain("the plugin shared")
  })
})
