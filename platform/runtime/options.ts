// The options of every `query()` call (spec 5.5, 5.7, 5.11).

import { chmodSync, mkdirSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"
import { z } from "zod"

import { shortDetail, type BlockedAttempt } from "../blocked/detect"
import { resolveModel } from "../budget/prices"
import {
  resultJsonSchema,
  type Agent,
  type PromptContext,
  type ToolSandbox,
  type ToolFindings,
  type ToolReminders,
  type ToolStore,
} from "../define"
import { buildChildEnv, type Credentials } from "./env"
import { agentToolName, policyDecision, structuredOutputTool } from "./policy"
import {
  builtinTools,
  CLAUDE_PATH,
  containerEnv,
  fixedContainerEnv,
  isBuiltinCall,
  REPO_DIR,
  githubReadLines,
  handoffLines,
  runKindLines,
  type HandoffSource,
  sandboxPromptLines,
  type RunContainer,
} from "./sandboxed"
import { wrapTools, type ToolFailure } from "./wrap-tools"

import type {
  HookCallback,
  Options,
  SessionStore,
  SpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk"
import type { JsonObject } from "@jrnxf/agents/chat/protocol"

import type { NetworkLevel } from "../sandbox/network"
import type { CallApprovals, ToolLedger } from "./ledger"
import type { StreamRun, ToolCall, ToolDecider } from "./runner"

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
  run: StreamRun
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
  /** The reminders of the run, for remind (reminders spec 4.3). */
  reminders?: ToolReminders
  /** The findings of the run, for the findings tools (findings spec 5.7). */
  findings?: ToolFindings
  /** The sandbox of the run, for the tools of a workspace (M4 6.4). */
  sandbox?: ToolSandbox
  /** The answers of the owner, for the check of an `ask` call (M4 6.4). */
  approvals?: CallApprovals
  onToolFailure: (failure: ToolFailure) => void
  /** Takes each block of a call (blocked attempts spec). */
  onBlocked?: (attempt: BlockedAttempt) => void
  /** Replaces the default policy hook, for example on resume (T26). */
  hooks?: Options["hooks"]
  /** True for a run that a person started (interactive session 5.1). */
  interactive?: boolean
}

function decision(
  permissionDecision: "allow" | "deny" | "defer",
  permissionDecisionReason?: string,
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
  /**
   * The network level of the run when `claude` runs in the sandbox with its
   * built-in tools (M4 6.4): the hook allows the built-in tools of that
   * level with no question.
   */
  builtins?: NetworkLevel
  /** Takes each call that the hook denied (blocked attempts spec). */
  onBlocked?: (attempt: BlockedAttempt) => void
  /**
   * The time of the hook in s. The decider runs the gate of pr.open, which
   * runs the whole check, so the hook must wait for it (hookTimeoutSec).
   */
  timeoutSec?: number
}

// The time of a hook that `claude` gives with no timeout of its own.
const defaultHookSec = 600

// The time of the hook beyond the steps: the follow grace of each step, the
// bundle and the card. No data fixes it: a card takes a few s.
const hookMarginSec = 120

/**
 * The time of the hook of a run. The gate of pr.open runs in the decider, so
 * the hook waits for each step of the check at its command time, plus the
 * margin. Never less than the default of `claude`.
 */
export function hookTimeoutSec(
  container?: Pick<RunContainer, "limits" | "checkSteps">,
): number {
  const steps = container?.checkSteps?.length ?? 0
  if (container === undefined || steps === 0) return defaultHookSec
  return Math.max(
    defaultHookSec,
    steps * (container.limits.commandSec + 30) + hookMarginSec,
  )
}

// The tool input comes from the child, so it passes a schema before a
// decider sees it.
const toolInput = z.record(z.string(), z.json())

// A tool that the agent does not define never runs.
export function policyHooks(
  agent: Agent,
  control: PolicyControl = {},
): NonNullable<Options["hooks"]> {
  const decide =
    control.decide ?? ((call: ToolCall) => policyDecision(agent, call.toolName))
  const timeoutSec = control.timeoutSec ?? defaultHookSec
  const callback: HookCallback = async (input, _toolUseId, { signal }) => {
    if (input.hook_event_name !== "PreToolUse") return {}
    // A deny of the policy itself is a blocked attempt. A stop is not, and
    // a deny of the decider is an answer of the owner, which approvals
    // holds already.
    const block = (reason: string) => {
      control.onBlocked?.({
        kind: "policy_denied",
        subject: input.tool_name,
        detail: shortDetail(reason),
        toolUseId: input.tool_use_id,
      })
      return decision("deny", reason)
    }
    if (control.gate && !(await control.gate(input.tool_use_id))) {
      return decision("deny", "The run stopped before this call.")
    }
    if (input.tool_name === structuredOutputTool && agent.result) {
      return decision("allow")
    }
    // Their effects end at the border of the sandbox (M4 6.3). The hook
    // keeps an honest `claude` to the list. It is not the border.
    if (
      control.builtins !== undefined &&
      isBuiltinCall(input.tool_name, control.builtins)
    ) {
      return decision("allow")
    }
    // A call of an agent tool can wait for the owner or for the budget. The
    // wait ends the stream, and a resume cannot go back into a subagent, so
    // its Agent call would get no result. Only the main agent calls them.
    if (typeof input.agent_id === "string" && input.agent_id !== "") {
      return block(
        `${input.tool_name} is a tool of the main agent. A subagent cannot call it.`,
      )
    }
    const toolName = agentToolName(agent, input.tool_name)
    if (toolName === null) {
      return block(`${input.tool_name} is not a tool of the agent ${agent.id}.`)
    }
    const parsed = toolInput.safeParse(input.tool_input ?? {})
    // A call with an input that the schema rejects cannot be judged, so it
    // fails closed: the decider never sees an empty stand-in.
    if (!parsed.success) {
      return block(`The input of ${input.tool_name} is not a JSON object.`)
    }
    // `claude` answers a hook past its time with a deny of its own. The
    // signal stops the decider then, so a late result opens no card for a
    // call that never runs. The own timer holds when `claude` sends no
    // cancel.
    const verdict = await decide(
      {
        toolName,
        toolUseId: input.tool_use_id,
        input: parsed.data as JsonObject,
      },
      {
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(timeoutSec * 1000),
        ]),
      },
    )
    return verdict.decision === "deny"
      ? decision("deny", verdict.reason)
      : decision(verdict.decision)
  }
  // A hook that fails must not let the call run without its decision.
  return {
    PreToolUse: [
      { hooks: [callback], onFailure: "block", timeout: timeoutSec },
    ],
  }
}

// No line limits the calls of a turn (spec 5.7).
export function systemPrompt(
  agent: Agent,
  interactive = false,
  source?: HandoffSource | null,
): string {
  return [
    `You are the agent "${agent.id}": ${agent.description.replace(/\.+$/, "")}.`,
    ...runKindLines(interactive),
    ...githubReadLines(agent),
    ...handoffLines(agent, source),
    "Use only the tools you have. Some tools ask the owner first, so a call can wait for an answer.",
  ].join("\n")
}

// The effort goes on every query: a resume, a recovery and a follow-up too.
// It does not stay in the session, and with no effort `claude` 2.1.332 sends
// "medium" (interactive session spec 3.1, spike 3).
function effortOption(run: StreamRun): Pick<Options, "effort"> {
  return run.effort == null ? {} : { effort: run.effort }
}

// No agent credit in a commit or a pull request: no Co-Authored-By trailer
// and no "Generated with Claude Code" line (tests/live/attribution.live.ts).
// The SDK sends these as flag settings, above the project settings, so a
// repository cannot turn the credit back on.
const NO_ATTRIBUTION: Options["settings"] = { attribution: false }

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
    model: input.run.model ?? agent.model,
    ...effortOption(input.run),
    maxTurns: agent.limits.maxTurns,
    cwd: dirs.cwd,
    env,
    strictMcpConfig: true,
    settingSources: [],
    settings: NO_ATTRIBUTION,
    tools: [],
    // Without a mode, the CLI can choose auto mode, which asks a classifier.
    // The checks tested the default mode with hooks.
    permissionMode: "default",
    mcpServers: wrapTools({
      agent,
      run: input.run,
      ledger: input.ledger,
      store: input.store,
      reminders: input.reminders,
      findings: input.findings,
      sandbox: input.sandbox,
      approvals: input.approvals,
      onToolFailure: input.onToolFailure,
      onBlocked: input.onBlocked,
      interactive: input.interactive,
    }),
    hooks: input.hooks ?? policyHooks(agent),
    abortController: input.abortController,
    systemPrompt: systemPrompt(agent, input.interactive, input.run.handoffFrom),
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

export type SandboxQueryOptionsInput = Omit<
  QueryOptionsInput,
  "dirs" | "credentials" | "sourceEnv" | "sessionStore"
> & {
  /** The container of the run, from its open workspace. */
  container: RunContainer
}

/**
 * The options of a `claude` that runs in the sandbox of its run, with its
 * built-in tools (M4 6.3). The service gives it no credential and no file:
 * the model proxy adds the credential, and the session is in the volume, so
 * it has no session store (D21).
 */
export function buildSandboxQueryOptions(
  input: SandboxQueryOptionsInput,
): Options {
  const { agent, container } = input
  const workspace = agent.workspace
  if (workspace === undefined) {
    throw new Error(`The agent ${agent.id} has no workspace.`)
  }
  // The model id, not an alias: `claude` and the model proxy each have an
  // alias map, and the proxy allows the ids of its own (M4 6.11).
  const model = resolveModel(input.run.model ?? agent.model)
  const fixed = fixedContainerEnv(container.limits.commandSec, model)
  return {
    model,
    ...effortOption(input.run),
    maxTurns: agent.limits.maxTurns,
    cwd: REPO_DIR,
    env: { ...fixed, ...container.proxyEnv },
    // The CLAUDE.md and the .claude folder of the repository, and no
    // setting of a user or of the host.
    settingSources: ["project"],
    settings: NO_ATTRIBUTION,
    strictMcpConfig: true,
    tools: builtinTools(container.network),
    // The Skill tool loads them. `skills` alone does not (M4 3.1).
    skills: "all",
    // The skills of the agent project, as one plugin in the skill folder
    // (decision 0004). `skills: "all"` covers them too.
    ...(container.plugin && {
      plugins: [{ type: "local" as const, path: container.plugin.path }],
    }),
    permissionMode: "default",
    mcpServers: wrapTools({
      agent,
      run: input.run,
      ledger: input.ledger,
      store: input.store,
      reminders: input.reminders,
      findings: input.findings,
      sandbox: input.sandbox,
      approvals: input.approvals,
      onToolFailure: input.onToolFailure,
      onBlocked: input.onBlocked,
      interactive: input.interactive,
    }),
    hooks: input.hooks ?? policyHooks(agent, { builtins: container.network }),
    abortController: input.abortController,
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: sandboxPromptLines(
        agent,
        container,
        input.interactive,
        input.run.handoffFrom,
      ),
    },
    title: agent.title(input.context),
    persistSession: true,
    includePartialMessages: true,
    // The binary of the image (M4 6.12). The SDK runs a path with no script
    // suffix as it is, so the command is this path and its flags.
    pathToClaudeCodeExecutable: CLAUDE_PATH,
    // Over stdin, not on the command line of `podman exec` on the host. The
    // binary of the image is the one of the SDK, so it takes this way.
    mcpServersDelivery: "initialize",
    spawnClaudeCodeProcess: ({ command, args, env, signal }) =>
      attachClaude(container, [command, ...args], {
        env: containerEnv(env, fixed, container.proxyEnv),
        signal,
      }),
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

// An abort ends the host side of the channel. `claude` in the container can
// live on after that (M4 3.1), so a cancel also kills the processes of the
// run, and a recovery kills them before the resume.
function attachClaude(
  container: RunContainer,
  command: string[],
  options: { env: Record<string, string>; signal: AbortSignal },
): SpawnedProcess {
  const child = container.attach(command, { env: options.env, cwd: REPO_DIR })
  const end = () => child.kill("SIGKILL")
  if (options.signal.aborted) end()
  else options.signal.addEventListener("abort", end, { once: true })
  return child
}
