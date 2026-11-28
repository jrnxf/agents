// Turns the tools of an agent into in-process SDK tools (spec 5.6, 5.7).

import {
  createSdkMcpServer,
  tool as sdkTool,
  type McpSdkServerConfigWithInstance,
} from "@anthropic-ai/claude-agent-sdk"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"

import {
  effectiveInputSchema,
  type Agent,
  type AnyTool,
  type ToolContext,
  type ToolName,
} from "../define"

// The CLI puts the tool_use_id of the model call in the `_meta` of each MCP
// tools/call request (risk U1 in tasks/plan.md).
export const toolUseIdMetaKey = "claudecode/toolUseId"

export type ToolFailure = {
  toolName: ToolName
  toolUseId: string | null
  message: string
}

export type WrapToolsInput = {
  agent: Agent
  run: { id: string }
  // The wrapper aborts the query when a call fails the run, so the model
  // gets no further turn.
  abortController: AbortController
  // The runner records the failure and ends the run as failed (spec 5.3).
  onToolFailure: (failure: ToolFailure) => void
}

const messageLimit = 300
const failedText = "The tool call failed, and the run stops."

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: value }], isError }
}

// The first line only, so no stack trace or long detail reaches the model or
// the record.
function shortMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const line = raw.split("\n", 1)[0]?.trim() ?? ""
  const message = line === "" ? "The tool failed with no message." : line
  return message.length > messageLimit
    ? `${message.slice(0, messageLimit - 1)}…`
    : message
}

function toolUseIdOf(extra: unknown): string | null {
  if (typeof extra !== "object" || extra === null) return null
  const meta: unknown = Reflect.get(extra, "_meta")
  if (typeof meta !== "object" || meta === null) return null
  const id: unknown = Reflect.get(meta, toolUseIdMetaKey)
  return typeof id === "string" && id !== "" ? id : null
}

function output(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined) return "Done."
  return JSON.stringify(value)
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

function wrapTool(input: WrapToolsInput, tool: AnyTool) {
  const { agent, run, abortController, onToolFailure } = input
  const schema = effectiveInputSchema(agent, tool)
  // `tool()` takes a raw shape. An object schema is also what the MCP
  // tools/list result needs.
  if (!(schema instanceof z.ZodObject)) {
    throw new Error(
      `The input of "${tool.name}" must be a Zod object to become an SDK tool.`
    )
  }
  const asksReason = agent.policy[tool.name] === "ask"
  // AnyTool takes `never` so that tools of every schema fit in one list. The
  // input is parsed with `tool.input` before this call.
  const handler = tool.handler as (
    input: unknown,
    context: ToolContext
  ) => unknown

  function failRun(toolUseId: string | null, message: string): CallToolResult {
    onToolFailure({ toolName: tool.name, toolUseId, message })
    abortController.abort()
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
          `The call of ${tool.name} came without a tool_use_id in _meta.`
        )
      }
      const values: Record<string, unknown> = { ...args }
      if (asksReason) delete values.reason
      const parsed = tool.input.safeParse(values)
      if (!parsed.success) {
        return text(shortMessage(z.prettifyError(parsed.error)), true)
      }
      const context: ToolContext = {
        run: { id: run.id },
        agent: { id: agent.id },
        toolCall: { id: toolUseId },
      }
      try {
        return text(output(await handler(parsed.data, context)))
      } catch (error) {
        if (tool.returnErrors) return text(shortMessage(error), true)
        return failRun(toolUseId, shortMessage(error))
      }
    }
  )
}

// One server for each server part of the tool names. The CLI names a tool
// mcp__<server key>__<tool>, so this keeps the SDK name equal to
// `toSdkName(tool.name)`.
export function wrapTools(
  input: WrapToolsInput
): Record<string, McpSdkServerConfigWithInstance> {
  const groups = new Map<string, ReturnType<typeof wrapTool>[]>()
  for (const tool of input.agent.tools) {
    const server = serverPart(tool.name)
    const group = groups.get(server) ?? []
    group.push(wrapTool(input, tool))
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
