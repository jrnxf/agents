import { afterAll, describe, expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type {
  HookCallback,
  HookInput,
  Options,
  SessionStore,
} from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"

import {
  defineAgent,
  defineTool,
  manual,
  toSdkName,
  type AgentDefinition,
} from "@/platform/define"

import { MissingCredentialError } from "./env"
import { memoryLedger } from "./ledger"
import {
  buildQueryOptions,
  policyHooks,
  prepareRunDirs,
  type QueryOptionsInput,
} from "./options"
import type { ToolCall } from "./runner"

const feedRead = defineTool({
  name: "rss.fetch",
  description: "Fetch one feed.",
  effect: "read",
  input: z.object({ url: z.string() }),
  handler: async () => "feed",
})

const mailSend = defineTool({
  name: "mail.send",
  description: "Send one mail.",
  effect: "write",
  input: z.object({ subject: z.string() }),
  handler: async () => "sent",
})

const result = z.object({
  sentence: z.string(),
  foldLabel: z.string().optional(),
})

const base: AgentDefinition = {
  id: "daily-digest",
  description: "Morning summary of feeds",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual()],
  tools: [feedRead, mailSend],
  limits: { maxTurns: 12 },
  title: ({ now }) => `Digest for ${now.toISOString().slice(0, 10)}`,
  prompt: () => "Write the digest.",
  result,
}

const agent = defineAgent(base)

const store: SessionStore = {
  append: async () => {},
  load: async () => null,
}

const dirs = {
  configDir: "/home/user/data/claude-config",
  cwd: "/home/user/data/work/daily-digest",
}

const source = {
  PATH: "/usr/bin:/bin",
  HOME: "/home/user",
  CLAUDE_CONFIG_DIR: "/home/user/.claude",
  ANTHROPIC_BASE_URL: "https://example.com",
  DATABASE_URL: "postgres://user:secret@192.0.2.1/agents",
}

function input(overrides: Partial<QueryOptionsInput> = {}): QueryOptionsInput {
  return {
    agent,
    run: { id: "run-0001" },
    context: { now: new Date("2026-11-28T07:00:00Z"), input: null },
    dirs,
    credentials: { planToken: "plan-token-for-tests", apiKey: "api-key" },
    sourceEnv: source,
    sessionStore: store,
    abortController: new AbortController(),
    ledger: memoryLedger(),
    onToolFailure: () => {},
    ...overrides,
  }
}

function preToolUse(options: Options): HookCallback {
  const callback = options.hooks?.PreToolUse?.[0]?.hooks[0]
  if (!callback) throw new Error("no PreToolUse hook")
  return callback
}

async function decide(
  options: Options,
  toolName: string,
  toolInput: unknown = {}
) {
  const hookInput: HookInput = {
    hook_event_name: "PreToolUse",
    session_id: "session-1",
    transcript_path: "/home/user/data/claude-config/session-1.jsonl",
    cwd: dirs.cwd,
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "toolu_test_0001",
  }
  const output = await preToolUse(options)(hookInput, "toolu_test_0001", {
    signal: new AbortController().signal,
  })
  if (!("hookSpecificOutput" in output)) throw new Error("no hook output")
  const specific = output.hookSpecificOutput
  if (specific?.hookEventName !== "PreToolUse") throw new Error("wrong event")
  return specific
}

describe("buildQueryOptions", () => {
  test("every option set isolates the child process", () => {
    const options = buildQueryOptions(input())
    expect(options.strictMcpConfig).toBe(true)
    expect(options.settingSources).toEqual([])
    expect(options.tools).toEqual([])
    expect(options.sessionStoreFlush).toBe("eager")
    expect(options.includePartialMessages).toBe(true)
    expect(options.env?.CLAUDE_CONFIG_DIR).toBe(dirs.configDir)
  })

  test("the session, the model and the limits come from the agent and the store", () => {
    const abortController = new AbortController()
    const options = buildQueryOptions(input({ abortController }))
    expect(options.sessionStore).toBe(store)
    expect(options.persistSession).toBe(true)
    expect(options.model).toBe("claude-haiku-5-5")
    expect(options.maxTurns).toBe(12)
    expect(options.cwd).toBe(dirs.cwd)
    expect(options.abortController).toBe(abortController)
    expect(options.title).toBe("Digest for 2026-11-28")
  })

  test("the permission mode is the one the checks tested, never auto", () => {
    expect(buildQueryOptions(input()).permissionMode).toBe("default")
  })

  test("the env of the plan pool holds only the OAuth token", () => {
    const env = buildQueryOptions(input()).env ?? {}
    const claude = Object.keys(env).filter((name) =>
      /^(claude|anthropic)/i.test(name)
    )
    expect(claude.sort()).toEqual([
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CONFIG_DIR",
    ])
    expect(env.DATABASE_URL).toBeUndefined()
  })

  test("the env of the API pool holds only the API key", () => {
    const apiAgent = defineAgent({
      ...base,
      pool: "api",
      budget: { usdPerMonth: 10, atBudget: "queue" },
    })
    const env = buildQueryOptions(input({ agent: apiAgent })).env ?? {}
    expect(env.ANTHROPIC_API_KEY).toBe("api-key")
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })

  test("a missing credential is a clear error that names the variable", () => {
    expect(() =>
      buildQueryOptions(input({ credentials: { apiKey: "api-key" } }))
    ).toThrow(MissingCredentialError)
    expect(() =>
      buildQueryOptions(input({ credentials: { apiKey: "api-key" } }))
    ).toThrow("CLAUDE_CODE_OAUTH_TOKEN")
  })

  test("the tools become in-process servers with the names of toSdkName", () => {
    const options = buildQueryOptions(input())
    const servers = options.mcpServers ?? {}
    expect(Object.keys(servers).sort()).toEqual(["mail", "rss"])
    for (const [key, server] of Object.entries(servers)) {
      expect(server.type).toBe("sdk")
      if (server.type === "sdk") expect(server.name).toBe(key)
    }
    expect(toSdkName(feedRead.name)).toBe("mcp__rss__fetch")
  })

  test("the system prompt holds no line that limits the calls of a turn", () => {
    const prompt = buildQueryOptions(input()).systemPrompt
    expect(typeof prompt).toBe("string")
    const text = String(prompt)
    expect(text).toContain("daily-digest")
    expect(text).not.toMatch(/at most|one tool|one call|per message|parallel/i)
  })

  test("the system prompt has no double period when the description ends with one", () => {
    const dotted = defineAgent({ ...base, description: "Morning summary." })
    const text = String(
      buildQueryOptions(input({ agent: dotted })).systemPrompt
    )
    expect(text).toContain('"daily-digest": Morning summary.\n')
    expect(text).not.toContain("..")
    expect(String(buildQueryOptions(input()).systemPrompt)).toContain(
      "Morning summary of feeds.\n"
    )
  })

  test("the output format comes from the result schema of the agent", () => {
    const options = buildQueryOptions(input())
    expect(options.outputFormat).toEqual({
      type: "json_schema",
      schema: z.toJSONSchema(result),
    })
    const plain = defineAgent({ ...base, result: undefined })
    expect(buildQueryOptions(input({ agent: plain })).outputFormat).toBe(
      undefined
    )
  })

  test("the default hook allows auto tools and defers ask tools", async () => {
    const options = buildQueryOptions(input())
    expect((await decide(options, "mcp__rss__fetch")).permissionDecision).toBe(
      "allow"
    )
    expect((await decide(options, "mcp__mail__send")).permissionDecision).toBe(
      "defer"
    )
  })

  test("the default hook allows the structured output of the result", async () => {
    const options = buildQueryOptions(input())
    expect((await decide(options, "StructuredOutput")).permissionDecision).toBe(
      "allow"
    )
  })

  test("the default hook denies every tool that the agent does not define", async () => {
    const options = buildQueryOptions(input())
    for (const name of ["Bash", "mcp__mail__delete", "mcp__other__send"]) {
      const output = await decide(options, name)
      expect(output.permissionDecision).toBe("deny")
      expect(output.permissionDecisionReason).toContain(name)
    }
  })

  test("a call whose input the hook cannot read is denied, and the decider never sees it", async () => {
    const seen: unknown[] = []
    const options = buildQueryOptions(
      input({
        hooks: policyHooks(agent, {
          decide: (call) => {
            seen.push(call)
            return { decision: "allow" }
          },
        }),
      })
    )
    for (const bad of ["text", [1, 2], { a: undefined }, { a: () => 1 }]) {
      const output = await decide(options, "mcp__rss__fetch", bad)
      expect(output.permissionDecision).toBe("deny")
      expect(output.permissionDecisionReason).toContain("mcp__rss__fetch")
    }
    expect(seen).toEqual([])
    // An input that is missing is an empty one, as before.
    const empty = await decide(options, "mcp__rss__fetch", undefined)
    expect(empty.permissionDecision).toBe("allow")
  })

  test("a failing hook blocks the call instead of letting it run", () => {
    const options = buildQueryOptions(input())
    expect(options.hooks?.PreToolUse?.[0]?.onFailure).toBe("block")
  })

  test("hooks from the caller replace the default hook", () => {
    const hooks: Options["hooks"] = { PreToolUse: [{ hooks: [] }] }
    expect(buildQueryOptions(input({ hooks })).hooks).toBe(hooks)
  })

  test("a decider decides the calls of agent tools, with the platform name and the input", async () => {
    const seen: ToolCall[] = []
    const hooks = policyHooks(agent, {
      decide: (call) => {
        seen.push(call)
        return { decision: "deny", reason: "The owner said no." }
      },
    })
    const output = await decide(
      buildQueryOptions(input({ hooks })),
      "mcp__mail__send",
      { subject: "Digest" }
    )
    expect(output.permissionDecision).toBe("deny")
    expect(output.permissionDecisionReason).toBe("The owner said no.")
    expect(seen).toEqual([
      {
        toolName: "mail.send",
        toolUseId: "toolu_test_0001",
        input: { subject: "Digest" },
      },
    ])
  })

  test("a decider never sees the structured output or a tool that the agent does not define", async () => {
    const seen: ToolCall[] = []
    const hooks = policyHooks(agent, {
      decide: (call) => {
        seen.push(call)
        return { decision: "allow" }
      },
    })
    const options = buildQueryOptions(input({ hooks }))
    expect((await decide(options, "StructuredOutput")).permissionDecision).toBe(
      "allow"
    )
    expect(
      (await decide(options, "mcp__mail__delete")).permissionDecision
    ).toBe("deny")
    expect(seen).toEqual([])
  })

  test("a gate that says no denies the call before the decider sees it", async () => {
    const seen: ToolCall[] = []
    const gated: string[] = []
    const hooks = policyHooks(agent, {
      gate: async (toolUseId) => {
        gated.push(toolUseId)
        return false
      },
      decide: (call) => {
        seen.push(call)
        return { decision: "allow" }
      },
    })
    const options = buildQueryOptions(input({ hooks }))
    for (const name of ["mcp__rss__fetch", "StructuredOutput"]) {
      expect((await decide(options, name)).permissionDecision).toBe("deny")
    }
    expect(gated).toEqual(["toolu_test_0001", "toolu_test_0001"])
    expect(seen).toEqual([])
  })

  test("the config dir must be absolute", () => {
    expect(() =>
      buildQueryOptions(
        input({ dirs: { configDir: "data/claude-config", cwd: dirs.cwd } })
      )
    ).toThrow("absolute")
  })
})

describe("prepareRunDirs", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "options-test-")))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test("it makes a private config dir and an empty work dir for the agent", () => {
    const dataDir = join(root, "data")
    const made = prepareRunDirs(dataDir, "daily-digest")
    expect(made).toEqual({
      configDir: join(dataDir, "claude-config"),
      cwd: join(dataDir, "work", "daily-digest"),
    })
    expect(statSync(made.configDir).mode & 0o777).toBe(0o700)
    expect(readdirSync(made.cwd)).toEqual([])
  })

  test("it makes a private config dir from one that is open", () => {
    const dataDir = join(root, "open")
    mkdirSync(join(dataDir, "claude-config"), { recursive: true })
    chmodSync(join(dataDir, "claude-config"), 0o755)
    const made = prepareRunDirs(dataDir, "daily-digest")
    expect(statSync(made.configDir).mode & 0o777).toBe(0o700)
  })

  test("a second call gives the same dirs", () => {
    const dataDir = join(root, "again")
    expect(prepareRunDirs(dataDir, "daily-digest")).toEqual(
      prepareRunDirs(dataDir, "daily-digest")
    )
  })

  test("a relative data dir becomes absolute", () => {
    const previous = process.cwd()
    process.chdir(root)
    try {
      const made = prepareRunDirs("relative-data", "daily-digest")
      expect(made.configDir).toBe(join(root, "relative-data", "claude-config"))
    } finally {
      process.chdir(previous)
    }
  })
})
