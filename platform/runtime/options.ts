// The options of every `query()` call (spec 5.5, 5.7, 5.11).

import { chmodSync, mkdirSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"
import type {
  HookCallback,
  Options,
  SessionStore,
} from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"

import { fromSdkName, type Agent, type PromptContext } from "../define"
import { buildChildEnv, type Credentials } from "./env"
import { wrapTools, type ToolFailure } from "./wrap-tools"

// The SDK tool that carries the structured result of a run.
const structuredOutputTool = "StructuredOutput"

export type RunDirs = {
  /** The config dir of the service, shared by all agents. */
  configDir: string
  /** The fixed working dir of one agent. */
  cwd: string
}

// The store key derives from `cwd`, so each agent keeps one fixed, empty
// dir (spec 5.5). The config dir holds the files of the CLI, so only the
// service user may read it.
export function prepareRunDirs(dataDir: string, agentId: string): RunDirs {
  const root = resolve(dataDir)
  const configDir = join(root, "claude-config")
  const cwd = join(root, "work", agentId)
  mkdirSync(configDir, { recursive: true, mode: 0o700 })
  // mkdir keeps the mode of a dir that exists already.
  chmodSync(configDir, 0o700)
  mkdirSync(cwd, { recursive: true })
  // The CLI keys sessions on the real path, and a symlink in the data dir
  // would give a second key.
  return { configDir: realpathSync(configDir), cwd: realpathSync(cwd) }
}

export type QueryOptionsInput = {
  agent: Agent
  run: { id: string }
  context: PromptContext
  dirs: RunDirs
  credentials: Credentials
  /** The env of the service, for the allowlisted names. */
  sourceEnv: Record<string, string | undefined>
  sessionStore: SessionStore
  abortController: AbortController
  onToolFailure: (failure: ToolFailure) => void
  /** Replaces the default policy hook, for example on resume (T26). */
  hooks?: Options["hooks"]
}

function decision(
  permissionDecision: "allow" | "deny" | "defer",
  permissionDecisionReason?: string
) {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse" as const,
      permissionDecision,
      ...(permissionDecisionReason === undefined
        ? {}
        : { permissionDecisionReason }),
    },
  }
}

// The policy of the agent on the first pass (spec 5.7). An `ask` call
// defers, and the service stores its approval. A tool that the agent does
// not define never runs.
export function policyHooks(agent: Agent): NonNullable<Options["hooks"]> {
  const callback: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {}
    if (input.tool_name === structuredOutputTool && agent.result) {
      return decision("allow")
    }
    let rule: string | undefined
    try {
      rule = agent.policy[fromSdkName(input.tool_name)]
    } catch {
      rule = undefined
    }
    if (rule === "auto") return decision("allow")
    if (rule === "ask") return decision("defer")
    return decision(
      "deny",
      `${input.tool_name} is not a tool of the agent ${agent.id}.`
    )
  }
  // A hook that fails must not let the call run without its decision.
  return { PreToolUse: [{ hooks: [callback], onFailure: "block" }] }
}

// No line limits the calls of a turn (spec 5.7).
export function systemPrompt(agent: Agent): string {
  return [
    `You are the agent "${agent.id}": ${agent.description}.`,
    "You run unattended. No person reads your replies while you work.",
    "Use only the tools you have. Some tools ask the owner first, so a call can wait for an answer.",
  ].join("\n")
}

// A pure builder: it reads no env and touches no file. `prepareRunDirs`
// makes the dirs.
export function buildQueryOptions(input: QueryOptionsInput): Options {
  const { agent, dirs } = input
  const env = buildChildEnv({
    pool: agent.pool,
    credentials: input.credentials,
    configDir: dirs.configDir,
    source: input.sourceEnv,
  })
  return {
    model: agent.model,
    maxTurns: agent.limits.maxTurns,
    cwd: dirs.cwd,
    env,
    strictMcpConfig: true,
    settingSources: [],
    tools: [],
    // Without a mode, the CLI can choose auto mode, which asks a classifier.
    // The checks tested the default mode with hooks.
    permissionMode: "default",
    mcpServers: wrapTools({
      agent,
      run: input.run,
      abortController: input.abortController,
      onToolFailure: input.onToolFailure,
    }),
    hooks: input.hooks ?? policyHooks(agent),
    abortController: input.abortController,
    systemPrompt: systemPrompt(agent),
    title: agent.title(input.context),
    // The store needs the local transcript, so persistence stays on.
    persistSession: true,
    sessionStore: input.sessionStore,
    sessionStoreFlush: "eager",
    includePartialMessages: true,
    ...(agent.result
      ? {
          outputFormat: {
            type: "json_schema" as const,
            schema: z.toJSONSchema(agent.result),
          },
        }
      : {}),
  }
}
