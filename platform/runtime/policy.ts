// Pure helpers of the tool policy. Both runners and the init check use them,
// so this file imports no SDK: the fake runner must load without it.

import { fromSdkName, type Agent, type ToolName } from "../define"

import type { Json, JsonObject } from "@jrnxf/agents/chat/protocol"

import type { ToolDecision } from "./runner"

// The SDK tool that carries the structured result of a run.
export const structuredOutputTool = "StructuredOutput"

// The default decider: the policy of the agent on the first pass (spec
// 5.7). An `ask` call defers, and the service stores its approval.
export function policyDecision(agent: Agent, toolName: ToolName): ToolDecision {
  return agent.policy[toolName] === "auto"
    ? { decision: "allow" }
    : { decision: "defer" }
}

/** The platform name of an SDK tool name, null when the agent lacks it. */
export function agentToolName(agent: Agent, sdkName: string): ToolName | null {
  try {
    const name = fromSdkName(sdkName)
    return Object.hasOwn(agent.policy, name) ? name : null
  } catch {
    return null
  }
}

export function toJsonObject(value: unknown): JsonObject {
  const json = JSON.parse(JSON.stringify(value ?? null)) as Json
  return json !== null && typeof json === "object" && !Array.isArray(json)
    ? json
    : {}
}
