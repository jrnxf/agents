import type { z } from "zod"

import type { Json } from "../runtime/events"
import { assertToolName, type ToolName } from "./names"

export type ToolEffect = "read" | "write"

// One entry of the key-value store of an agent.
export type StoreEntry = { key: string; value: Json; updatedAt: Date }

// The key-value store of the agent of the run (spec 6). The platform fixes the
// agent, so a tool can reach no other agent's keys.
export type ToolStore = {
  get: (key: string) => Promise<StoreEntry | null>
  set: (key: string, value: Json) => Promise<void>
}

// A later task adds the logger.
export type ToolContext = {
  /** The number is the run number of the agent, when the caller knows it. */
  run: { id: string; number?: number }
  agent: { id: string }
  toolCall: { id: string }
  store: ToolStore
}

export type ApprovalField = { label: string; value: string }

// What the approval card shows. The model supplies the reason, not the tool.
export type ApprovalView = {
  question: string
  effect: string
  fields: readonly ApprovalField[]
  body?: string
}

export type ToolDefinition<S extends z.ZodType, Output> = {
  name: string
  description: string
  effect: ToolEffect
  input: S
  approval?: (input: z.output<S>) => ApprovalView
  // Runs after a crash for a write call that has a start record and no
  // result. It returns the result of the earlier call, or null when the call
  // did not take effect.
  reconcile?: (
    context: ToolContext & { input: z.output<S> }
  ) => NoInfer<Output> | null | Promise<NoInfer<Output> | null>
  // Errors go back to the model as a tool result and do not fail the step.
  returnErrors?: boolean
  handler: (
    input: z.output<S>,
    context: ToolContext
  ) => Output | Promise<Output>
}

export type Tool<S extends z.ZodType = z.ZodType, Output = unknown> = Readonly<
  Omit<ToolDefinition<S, Output>, "name" | "returnErrors"> & {
    name: ToolName
    returnErrors: boolean
  }
>

// Consumers hold tools with different schemas in one list. The callbacks take
// `never` so that every tool fits: the platform parses the input with the
// schema of the tool before it calls them.
export type AnyTool = Readonly<{
  name: ToolName
  description: string
  effect: ToolEffect
  input: z.ZodType
  approval?: (input: never) => ApprovalView
  reconcile?: (context: ToolContext & { input: never }) => unknown
  returnErrors: boolean
  handler: (input: never, context: ToolContext) => unknown
}>

export function defineTool<S extends z.ZodType, Output>(
  definition: ToolDefinition<S, Output>
): Tool<S, Output> {
  assertToolName(definition.name)
  return Object.freeze({
    ...definition,
    name: definition.name,
    returnErrors: definition.returnErrors ?? false,
  })
}
