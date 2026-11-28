// Platform events: what the runner tells the rest of the service about a run
// (spec 5.4). The mapper makes them from SDK messages. They are plain JSON,
// so the event log, the SSE stream and the fake runner can share them, and
// no module outside platform/runtime/ needs the SDK types.
//
// Left out on purpose:
// - Tool input deltas (input_json_delta) and thinking signatures. The full
//   input comes with tool.input, and the UI shows no partial input.
// - system:status, system:thinking_tokens (an estimate that the final usage
//   replaces), command_lifecycle, hook attachments and the other SDK
//   progress messages.
// - Subagent frames (parent_tool_use_id set). V1 agents get no Task tool.
// - The usage snapshot on each assistant message. The SDK sends the
//   output count of the message start there, so step.usage reads the final
//   message_delta.
// - A live cost during a query. Cost arrives with each result. The budget
//   (spec 5.10) reads the result, so a live value is a later need.

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json }

export type JsonObject = { [key: string]: Json }

export type StepKind = "text" | "thinking" | "tool"

/**
 * - done: the block ended, or the tool returned a result.
 * - error: the tool result was an error, a denial included.
 * - dropped: the SDK keeps only the last deferred call of a turn, so it
 *   dropped this call. The model calls it again after the resume (spec 5.7).
 * - stopped: the query ended before the step ended.
 */
export type StepStatus = "done" | "error" | "dropped" | "stopped"

export type TokenCounts = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  /** Already counted inside outputTokens. */
  thinkingTokens: number
}

export type RunStartEvent = {
  type: "run.start"
  model: string
  /** The tool list of system:init. T10 checks it against the definition. */
  tools: string[]
  sessionId: string
  /** True when the stream continues a run from a saved mapper state. */
  resumed: boolean
}

export type StepStartEvent =
  | {
      type: "step.start"
      step: number
      kind: "text" | "thinking"
      toolName?: undefined
      toolUseId?: undefined
    }
  | {
      type: "step.start"
      step: number
      kind: "tool"
      toolName: string
      toolUseId: string
    }

export type StepEndEvent = {
  type: "step.end"
  step: number
  kind: StepKind
  status: StepStatus
  /**
   * The time from step start to step end. A tool step that waited for the
   * owner counts from the resume, so the wait is not part of it.
   */
  durationMs: number
  /** The full text of a text or thinking step. Deltas are not stored. */
  text?: string
}

export type ToolInputEvent = {
  type: "tool.input"
  step: number
  toolName: string
  toolUseId: string
  input: JsonObject
}

export type ToolResultEvent = {
  type: "tool.result"
  /** Null when the mapper does not know the call, as after a lost state. */
  step: number | null
  toolUseId: string
  isError: boolean
  /** The text of the result. Other blocks show as a type name. */
  output: string
}

export type ApprovalRequestEvent = {
  type: "approval.request"
  step: number | null
  toolName: string
  toolUseId: string
  input: JsonObject
}

/** The tokens of one step, from the final usage of its model call. */
export type StepUsageEvent = TokenCounts & {
  type: "step.usage"
  step: number
}

/**
 * The cost of one query, from its result, split over the steps of the
 * query by token weight. Each step cost is an estimate (risk R8).
 */
export type CostEvent = {
  type: "cost"
  /** The cost of this query: the change of totalCostUsd. */
  queryCostUsd: number
  /** The running total of the session, as the SDK reports it. */
  totalCostUsd: number
  steps: { step: number; costUsd: number }[]
  estimate: true
}

export type RateLimitSampleEvent = {
  type: "rate_limit.sample"
  /** The window name, such as "seven_day". Null when the event names none. */
  window: string | null
  /** A fraction from 0 to 1. Null when the event holds no value. */
  utilization: number | null
  /** Unix seconds. */
  resetsAt: number | null
  status: string
}

/**
 * The result of one query. "deferred" means the run waits for the owner.
 * A tool_deferred_unavailable result is not mapped: it is the replay of
 * the defer at the start of a resumed stream, not the end of the run.
 */
export type ResultEvent = {
  type: "result"
  status: "success" | "error" | "deferred"
  subtype: string
  stopReason: string | null
  terminalReason: string | null
  /** The running total of the session. The run cost is the last value. */
  totalCostUsd: number
  costIsEstimate: true
  /**
   * The tokens of every model call of the session, side calls of the SDK
   * included, so this can be more than the sum of the step usage.
   */
  usage: TokenCounts
  text: string | null
  structuredOutput: Json | null
  errors: string[]
}

/** The session store failed to save a part of the transcript. */
export type MirrorErrorEvent = {
  type: "mirror_error"
  error: string
  sessionId: string
}

/**
 * A message that the owner sent into the live run (spec 5.8). It sits where
 * the message enters the context of the model: before the next model call.
 */
export type SteerEvent = {
  type: "steer"
  /** The id that steer() of the runner gave. */
  id: string
  text: string
}

/**
 * The end marker of a cancelled run (spec 5.8). The service writes it, not
 * the runner: a queued run and a waiting run have no stream. It comes after
 * the last event of the stream, so the transcript ends with it.
 */
export type RunCancelEvent = {
  type: "run.cancel"
  /** The state the run was in when the owner cancelled it. */
  from: "queued" | "running" | "waiting"
  /** The last step the run had, or null when it had none. */
  step: number | null
}

export type StoredEventBody =
  | RunStartEvent
  | StepStartEvent
  | StepEndEvent
  | ToolInputEvent
  | ToolResultEvent
  | ApprovalRequestEvent
  | StepUsageEvent
  | CostEvent
  | RateLimitSampleEvent
  | ResultEvent
  | MirrorErrorEvent
  | SteerEvent
  | RunCancelEvent

/** An event for the event log, with its sequence number in the run. */
export type StoredEvent = StoredEventBody & { seq: number }

/** A delta goes to live clients only. It is not in the event log. */
export type TextDeltaEvent = {
  type: "text.delta"
  step: number
  text: string
  stored: false
}

export type ThinkingDeltaEvent = {
  type: "thinking.delta"
  step: number
  text: string
  stored: false
}

export type DeltaEvent = TextDeltaEvent | ThinkingDeltaEvent

export type PlatformEvent = StoredEvent | DeltaEvent

export function isStored(event: PlatformEvent): event is StoredEvent {
  return "seq" in event
}
