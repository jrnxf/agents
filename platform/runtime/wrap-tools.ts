// Turns the tools of an agent into in-process SDK tools (spec 5.6, 5.7).

import {
  createSdkMcpServer,
  tool as sdkTool,
  type McpSdkServerConfigWithInstance,
} from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"

import {
  effectiveInputSchema,
  type Agent,
  type AnyTool,
  type ToolName,
  type ToolSandbox,
  type ToolFindings,
  type ToolReminders,
  type ToolStore,
} from "../define"
import { ownerAskName } from "../tools/owner"
import {
  createToolCaller,
  failedText,
  prepareCall,
  type CallApprovals,
  type ToolCaller,
  type ToolLedger,
} from "./ledger"

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"

import type { BlockedAttempt } from "../blocked/detect"
import type { ToolFailureFacts } from "./tool-failure"

// The CLI puts the tool_use_id of the model call in the `_meta` of each MCP
// tools/call request (risk U1 of the V1 build plan).
export const toolUseIdMetaKey = "claudecode/toolUseId"

export type ToolFailure = {
  toolName: ToolName
  toolUseId: string | null
  message: string
  /** The layer and the status of the service that failed, when known. */
  facts?: ToolFailureFacts
}

export type WrapToolsInput = {
  agent: Agent
  run: { id: string; number?: number }
  /** Each call goes through the ledger (spec 5.6). */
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
  // The runner records the failure, stops the turn and ends the run as
  // failed (spec 5.3). The wrapper does not abort: an abort ends the input
  // of the child, and the runner then cannot interrupt the turn.
  onToolFailure: (failure: ToolFailure) => void
  /** Takes each block of a call (blocked attempts spec). */
  onBlocked?: (attempt: BlockedAttempt) => void
  /**
   * True for a run that a person started (interactive session 5.1). Only
   * such a run offers `owner.ask`: no one answers in an unattended run.
   */
  interactive?: boolean
}

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: value }], isError }
}

function toolUseIdOf(extra: unknown): string | null {
  if (typeof extra !== "object" || extra === null) return null
  const meta: unknown = Reflect.get(extra, "_meta")
  if (typeof meta !== "object" || meta === null) return null
  const id: unknown = Reflect.get(meta, toolUseIdMetaKey)
  return typeof id === "string" && id !== "" ? id : null
}

function serverPart(name: ToolName): string {
  const [server] = name.split(".")
  if (server === undefined) throw new Error(`no server part in "${name}"`)
  return server
}

function toolPart(name: ToolName): string {
  const [, part] = name.split(".")
  if (part === undefined) throw new Error(`no tool part in "${name}"`)
  return part
}

function wrapTool(input: WrapToolsInput, callTool: ToolCaller, tool: AnyTool) {
  const { agent, onToolFailure } = input
  const schema = effectiveInputSchema(agent, tool)
  // `tool()` takes a raw shape. An object schema is also what the MCP
  // tools/list result needs.
  if (!(schema instanceof z.ZodObject)) {
    throw new Error(
      `The input of "${tool.name}" must be a Zod object to become an SDK tool.`,
    )
  }

  function failRun(toolUseId: string | null, message: string): CallToolResult {
    onToolFailure({ toolName: tool.name, toolUseId, message })
    return text(failedText, true)
  }

  return sdkTool(
    toolPart(tool.name),
    tool.description,
    schema.shape,
    async (args, extra) => {
      const toolUseId = toolUseIdOf(extra)
      // The ledger and the approval key on this id, so a call without it
      // must not run.
      if (toolUseId === null) {
        return failRun(
          null,
          `The call of ${tool.name} came without a tool_use_id in _meta.`,
        )
      }
      const prepared = prepareCall(agent, tool, toolUseId, args)
      // An input that does not fit is an error result, and the run goes on.
      if ("error" in prepared) return text(prepared.error, true)
      const result = await callTool(prepared.call)
      if (result.failure !== null) {
        onToolFailure({
          toolName: tool.name,
          toolUseId,
          message: result.failure,
          ...(result.failureFacts === undefined
            ? {}
            : { facts: result.failureFacts }),
        })
      }
      return text(result.text, result.isError)
    },
  )
}

// One server for each server part of the tool names. The CLI names a tool
// mcp__<server key>__<tool>, so this keeps the SDK name equal to
// `toSdkName(tool.name)`.
export function wrapTools(
  input: WrapToolsInput,
): Record<string, McpSdkServerConfigWithInstance> {
  const callTool = createToolCaller({
    ledger: input.ledger,
    run: input.run,
    agent: { id: input.agent.id },
    store: input.store,
    reminders: input.reminders,
    findings: input.findings,
    sandbox: input.sandbox,
    approvals: input.approvals,
    onBlocked: input.onBlocked,
  })
  const groups = new Map<string, ReturnType<typeof wrapTool>[]>()
  for (const tool of input.agent.tools) {
    if (tool.name === ownerAskName && input.interactive !== true) continue
    const server = serverPart(tool.name)
    const group = groups.get(server) ?? []
    group.push(wrapTool(input, callTool, tool))
    groups.set(server, group)
  }
  const servers: Record<string, McpSdkServerConfigWithInstance> = {}
  for (const [name, tools] of groups) {
    // Every tool stays in the prompt, never behind tool search, so the model
    // sees the same list on each run.
    servers[name] = createSdkMcpServer({ name, tools, alwaysLoad: true })
  }
  return servers
}
