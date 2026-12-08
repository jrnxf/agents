// One real run on the Claude Agent SDK (spec 13, the live level). It costs
// a fraction of a cent, so only `bun run test:live` runs it. The name ends
// in .live.ts, which `bun test` does not pick up, and `bun run check` never
// calls this script.
//
// It checks what the fakes cannot: that a real model call streams text, that
// the system:init tool list is the definition, that the CLI sends the
// tool_use id in _meta (U1), and that a run has a cost.
//
// The credential: CLAUDE_CODE_OAUTH_TOKEN, or ANTHROPIC_API_KEY for the api
// pool. With one, the run uses the options of the service unchanged, and the
// test also checks the isolation of the config dir. With none, the run falls
// back to the stored login of the machine: the test builds the options with
// a placeholder credential, then takes the credential and the config dir out
// of the env before the query starts. The platform code has no switch for
// this. The test passes its own query function.

import {
  query,
  type Options,
  type SDKMessage,
  type SDKSystemMessage,
  type SessionStore,
  type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk"
import { afterAll, expect, test } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, relative, sep } from "node:path"
import { z } from "zod"

import { removeClaudeProject } from "./support"
import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
} from "@/platform/define"
import { configDirVariable, type Credentials } from "@/platform/runtime/env"
import { checkInitTools, expectedSdkTools } from "@/platform/runtime/init-check"
import { createSdkRunner } from "@/platform/runtime/sdk-runner"

import type { PlatformEvent } from "@jrnxf/agents/chat/protocol"

const planVariable = "CLAUDE_CODE_OAUTH_TOKEN"
const apiVariable = "ANTHROPIC_API_KEY"

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-smoke-")))
afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true })
  removeClaudeProject(dataDir, "live-smoke")
})

const handlerIds: string[] = []

const readNote = defineTool({
  name: "notes.read",
  description: "Reads a note by its name.",
  effect: "read",
  input: z.object({ name: z.string() }),
  handler: async (input, context) => {
    handlerIds.push(context.toolCall.id)
    return `Note ${input.name}: eggs, milk, bread.`
  },
})

const shared = {
  id: "live-smoke",
  description: "The live smoke test",
  model: "claude-haiku-5-5",
  triggers: [manual()],
  tools: [readNote],
  limits: { maxTurns: 4 },
  title: () => "Live smoke",
  prompt: () =>
    "Read the note groceries with the notes tool. Then list its items in one short sentence.",
}

// The values never leave this block: the test prints only which path it took.
type Setup = {
  definition: AgentDefinition
  credentials: Credentials
  storedLogin: boolean
}

function setup(): Setup {
  const planToken = process.env[planVariable]
  if (planToken !== undefined && planToken !== "") {
    return {
      definition: {
        ...shared,
        pool: "plan",
        budget: { usdPerWeek: 5, atBudget: "ask" },
      },
      credentials: { planToken },
      storedLogin: false,
    }
  }
  const apiKey = process.env[apiVariable]
  if (apiKey !== undefined && apiKey !== "") {
    return {
      definition: {
        ...shared,
        pool: "api",
        budget: { usdPerMonth: 5, atBudget: "ask" },
      },
      credentials: { apiKey },
      storedLogin: false,
    }
  }
  return {
    definition: {
      ...shared,
      pool: "plan",
      budget: { usdPerWeek: 5, atBudget: "ask" },
    },
    credentials: { planToken: "placeholder-for-the-stored-login" },
    storedLogin: true,
  }
}

function keyOf(key: { projectKey: string; sessionId: string }): string {
  return `${key.projectKey}/${key.sessionId}`
}

function memoryStore(): SessionStore {
  const entries = new Map<string, SessionStoreEntry[]>()
  return {
    append: async (key, added) => {
      entries.set(keyOf(key), [...(entries.get(keyOf(key)) ?? []), ...added])
    },
    load: async (key) => entries.get(keyOf(key)) ?? null,
  }
}

function withoutCredential(options: Options | undefined): Options | undefined {
  if (options?.env === undefined) return options
  const env = { ...options.env }
  delete env[planVariable]
  delete env[apiVariable]
  delete env[configDirVariable]
  return { ...options, env }
}

function isInside(path: string, dir: string): boolean {
  const rest = relative(dir, path)
  return rest === "" || (!rest.startsWith("..") && !rest.startsWith(sep))
}

// Only the names in the personal config dir, never the contents of a file.
function personalNames(kind: "skills" | "commands" | "agents"): string[] {
  const dir = join(homedir(), ".claude", kind)
  if (!existsSync(dir)) return []
  return readdirSync(dir).map((name) => name.replace(/\.md$/, ""))
}

test("one real run streams text, matches the tools and carries the _meta id", async () => {
  const { definition, credentials, storedLogin } = setup()
  const agent = defineAgent(definition)
  const seen: { init: SDKSystemMessage | null } = { init: null }
  const modelToolUseIds: string[] = []

  // The real query, with a tap on the raw messages. With no credential it
  // also takes the credential and the config dir out of the env.
  const tapped: typeof query = (params) => {
    const run = query({
      ...params,
      options: storedLogin ? withoutCredential(params.options) : params.options,
    })
    const iterate = run[Symbol.asyncIterator].bind(run)
    run[Symbol.asyncIterator] = async function* () {
      for await (const message of { [Symbol.asyncIterator]: iterate }) {
        record(message)
        yield message
      }
    }
    return run
  }
  const record = (message: SDKMessage) => {
    if (message.type === "system" && message.subtype === "init") {
      seen.init = message
    }
    if (message.type === "assistant") {
      for (const content of message.message.content) {
        if (content.type === "tool_use") modelToolUseIds.push(content.id)
      }
    }
  }

  if (storedLogin) {
    console.log(
      `No ${planVariable} or ${apiVariable} is set: the run used the stored login, and config-dir isolation was not tested.`,
    )
  }

  const runner = createSdkRunner({
    sessionStore: memoryStore(),
    dataDir,
    credentials,
    sourceEnv: process.env,
    query: tapped,
  })
  const handle = runner.start({
    agent,
    run: { id: "live-smoke-run" },
    context: { now: new Date(), input: null, runNumber: 1 },
  })
  const events: PlatformEvent[] = []
  for await (const event of handle.events) events.push(event)
  const outcome = await handle.outcome

  const result = events.findLast((event) => event.type === "result")
  console.log(
    JSON.stringify({
      status: outcome.status,
      failure: outcome.status === "failed" ? outcome.failure : undefined,
      subtype: result?.subtype,
      stopReason: result?.stopReason,
      terminalReason: result?.terminalReason,
      totalCostUsd: result?.totalCostUsd,
      usage: result?.usage,
      textDeltas: events.filter((event) => event.type === "text.delta").length,
      toolInputs: events.filter((event) => event.type === "tool.input").length,
      handlerCalls: handlerIds.length,
    }),
  )

  expect(outcome.status).toBe("finished")
  if (outcome.status !== "finished") return
  expect(events.some((event) => event.type === "text.delta")).toBe(true)

  const start = events.find((event) => event.type === "run.start")
  expect(start?.tools).toEqual(expectedSdkTools(agent))
  expect(start?.tools).toEqual(["mcp__notes__read"])
  expect(checkInitTools(agent, start?.tools ?? []).ok).toBe(true)

  // U1: the handler runs only with an id from _meta, and that id is the
  // tool_use id of the model.
  const inputIds = events.flatMap((event) =>
    event.type === "tool.input" ? [event.toolUseId] : [],
  )
  expect(handlerIds.length).toBeGreaterThan(0)
  expect(handlerIds).toEqual(inputIds)
  expect(handlerIds).toEqual(modelToolUseIds)

  expect(outcome.result.totalCostUsd).toBeGreaterThan(0)

  if (storedLogin) return
  const message = seen.init
  expect(message).not.toBeNull()
  if (message === null) return
  for (const name of personalNames("skills")) {
    expect(message.skills).not.toContain(name)
  }
  for (const name of personalNames("commands")) {
    expect(message.slash_commands).not.toContain(name)
  }
  for (const name of personalNames("agents")) {
    expect(message.agents ?? []).not.toContain(name)
  }
  const personalDir = join(homedir(), ".claude")
  for (const plugin of message.plugins) {
    expect(isInside(plugin.path, personalDir)).toBe(false)
  }
  // memory_paths is not in the SDK type, so it is read as plain data.
  const raw: Record<string, unknown> = { ...message }
  const memoryPaths: unknown = raw.memory_paths
  const paths: unknown[] = Array.isArray(memoryPaths)
    ? memoryPaths
    : memoryPaths !== null && typeof memoryPaths === "object"
      ? Object.values(memoryPaths)
      : []
  for (const path of paths) {
    expect(typeof path === "string" && isInside(path, dataDir)).toBe(true)
  }
}, 120_000)
