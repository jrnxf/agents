// The pure rules of Send now (interactive session spec 5.3). The runner
// (sdk-runner.ts) keeps the state. This file says what an interrupt result
// cut and what becomes of the steers that the cut turn started with.

import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk"
import type { SteerNowEvent } from "@jrnxf/agents/chat/protocol"

/** The terminal reasons of a result that an interrupt cut. */
export type AbortReason = "aborted_streaming" | "aborted_tools"

/**
 * The reason when an interrupt cut the turn of the result, else null.
 * `claude` 2.1.332 writes `aborted_tools` for a cut during a tool call and
 * `aborted_streaming` for a cut during model text (spike 1).
 */
export function abortReason(result: SDKResultMessage): AbortReason | null {
  const reason = result.terminal_reason
  return reason === "aborted_streaming" || reason === "aborted_tools"
    ? reason
    : null
}

/**
 * What the interrupt cut, and what the runner does with the steers that the
 * cut turn started with (`members`, in their order). After a cut of model
 * text, nothing of the turn ran, so the runner pushes each one again, once.
 * After a cut during a tool call, a tool of the turn may have run, so the
 * runner holds them for the owner.
 */
export function cutTurn(
  reason: AbortReason,
  members: readonly string[],
): Pick<SteerNowEvent, "cut" | "resent" | "held"> {
  if (members.length === 0) {
    return {
      cut: reason === "aborted_tools" ? "tool" : "text",
      resent: [],
      held: [],
    }
  }
  return reason === "aborted_streaming"
    ? { cut: "steer", resent: [...members], held: [] }
    : { cut: "steer", resent: [], held: [...members] }
}
