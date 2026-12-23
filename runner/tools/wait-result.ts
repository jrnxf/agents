// The result of `thread.wait` (tools for threads spec 5.6): the tool builds it
// here, and the runner reads it back here at start, to know whether a stored
// wait of a parent gave the end of a child (build plan, gap 15). One shape in
// one file, so a change of the result cannot break the read.

import { z } from "zod"

import type { Entry } from "@jrnxf/agents/chat/protocol"

/** The name of `thread.wait` in a log, as Claude Code names a tool of MCP. */
export const WAIT_TOOL_NAME = "mcp__thread__wait"

export type WaitedThread = {
  thread: string
  title: string | null
  state: string
  /** Why the thread does not run, when it has a reason. */
  reason?: string
  answer: string | null
}

export type WaitResult = { timedOut: boolean; threads: WaitedThread[] }

export function waitResult(
  timedOut: boolean,
  threads: WaitedThread[],
): WaitResult {
  return { timedOut, threads }
}

const storedSchema = z.object({
  timedOut: z.boolean(),
  threads: z.array(z.object({ thread: z.string() })),
})

/** The threads whose state a stored wait result gave, or none. */
function threadsOf(output: string): string[] {
  let value: unknown
  try {
    value = JSON.parse(output)
  } catch {
    return []
  }
  const parsed = storedSchema.safeParse(value)
  return parsed.success ? parsed.data.threads.map((one) => one.thread) : []
}

/**
 * True when a call of `thread.wait` in this log, with a result after `at`,
 * gave the state of `thread`. The call is found by the tool name of its
 * step, so the output of another tool that holds the same text never counts.
 */
export function waitGave(
  entries: readonly Entry[],
  thread: string,
  at: number,
): boolean {
  const waits = new Set<string>()
  for (const entry of entries) {
    // A log event is loose: read each field as unknown.
    const event = entry.event as Record<string, unknown>
    if (
      event.type === "step.start" &&
      event.toolName === WAIT_TOOL_NAME &&
      typeof event.toolUseId === "string"
    ) {
      waits.add(event.toolUseId)
      continue
    }
    if (
      event.type === "tool.result" &&
      entry.at > at &&
      event.isError !== true &&
      typeof event.toolUseId === "string" &&
      typeof event.output === "string" &&
      waits.has(event.toolUseId) &&
      threadsOf(event.output).includes(thread)
    ) {
      return true
    }
  }
  return false
}
