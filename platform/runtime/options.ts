// The options of every `query()` call (spec 5.5, 5.7, 5.11).

import { chmodSync, mkdirSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"
import type {
  HookCallback,
  Options,
  SessionStore,
} from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"

import {
  resultJsonSchema,
  type Agent,
  type PromptContext,
  type ToolSandbox,
  type ToolStore,
} from "../define"
import { buildChildEnv, type Credentials } from "./env"
import type { JsonObject } from "./events"
import { agentToolName, policyDecision, structuredOutputTool } from "./policy"
import type { ToolCall, ToolDecider } from "./runner"
import type { CallApprovals, ToolLedger } from "./ledger"
import { wrapTools, type ToolFailure } from "./wrap-tools"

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
  run: { id: string; number?: number }
  context: PromptContext
  dirs: RunDirs
  credentials: Credentials
  /** The env of the service, for the allowlisted names. */
  sourceEnv: Record<string, string | undefined>
  sessionStore: SessionStore
  abortController: AbortController
  /** The ledger of the tool calls of the run (spec 5.6). */
  ledger: ToolLedger
  /** The store of the agent, for kv.get and kv.set (spec 6). */
  store?: ToolStore
  /** The sandbox of the run, for the tools of a workspace (M4 6.4). */
  sandbox?: ToolSandbox
  /** The answers of the owner, for the check of an `ask` call (M4 6.4). */
  approvals?: CallApprovals
  onToolFailure: (failure: ToolFailure) => void
  onToolOutput?: (toolUseId: string, chunk: string) => void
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

export type PolicyControl = {
  /**
   * Holds a call until the runner has checked the tools of the child. A
   * false verdict denies the call.
   */
  gate?: (toolUseId: string) => Promise<boolean>
  /** Decides the calls of agent tools. The default is policyDecision. */
  decide?: ToolDecider
}

// The tool input comes from the child, so it passes a schema before a
// decider sees it.
const toolInput = z.record(z.string(), z.json())

// A tool that the agent does not define never runs.
export function policyHooks(
  agent: Agent,
  control: PolicyControl = {}
): NonNullable<Options["hooks"]> {
  const decide =
    control.decide ?? ((call: ToolCall) => policyDecision(agent, call.toolName))
  const callback: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {}
    if (control.gate && !(await control.gate(input.tool_use_id))) {
      return decision("deny", "The run stopped before this call.")
    }
    if (input.tool_name === structuredOutputTool && agent.result) {
      return decision("allow")
    }
    const toolName = agentToolName(agent, input.tool_name)
    if (toolName === null) {
      return decision(
        "deny",
        `${input.tool_name} is not a tool of the agent ${agent.id}.`
      )
    }
    const parsed = toolInput.safeParse(input.tool_input ?? {})
    // A call with an input that the schema rejects cannot be judged, so it
    // fails closed: the decider never sees an empty stand-in.
    if (!parsed.success) {
      return decision(
        "deny",
        `The input of ${input.tool_name} is not a JSON object.`
      )
    }
    const verdict = await decide({
      toolName,
      toolUseId: input.tool_use_id,
      input: parsed.data as JsonObject,
    })
    return verdict.decision === "deny"
      ? decision("deny", verdict.reason)
      : decision(verdict.decision)
  }
  // A hook that fails must not let the call run without its decision.
  return { PreToolUse: [{ hooks: [callback], onFailure: "block" }] }
}

// No line limits the calls of a turn (spec 5.7).
export function systemPrompt(agent: Agent): string {
  return [
    `You are the agent "${agent.id}": ${agent.description.replace(/\.+$/, "")}.`,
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
      ledger: input.ledger,
      store: input.store,
      sandbox: input.sandbox,
      approvals: input.approvals,
      onToolFailure: input.onToolFailure,
      onToolOutput: input.onToolOutput,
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
            schema: resultJsonSchema(agent.result),
          },
        }
      : {}),
  }
}
