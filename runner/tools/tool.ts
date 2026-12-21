// The type of a thread tool (tools for threads spec, section 5.1): a zod
// input, a description, a handler that takes the context of the calling
// thread, and a mark for a tool that changes something. No transport and no
// driver code: the tool server of `runner/mcp/` serves these.

import type {
  Command,
  Entry,
  Receipt,
  ThreadState,
  ThreadSummary,
} from "@jrnxf/agents/chat/protocol"
import type { z } from "zod"

import type { Children } from "../core/children"
import type {
  ApprovalAsk,
  ApprovalReply,
  DriverChoice,
  DriverModes,
} from "../queue/types"

/** The MCP paths of the tool server. Each one is one MCP server. */
export const TOOL_SERVERS = ["thread", "pr"] as const
export type ToolServerName = (typeof TOOL_SERVERS)[number]

/** What the tool server knows of the calling thread, from its token. */
export type Caller = {
  thread: string
  /** The turn that runs. A call comes only during a live turn. */
  turn: string
  /** Ends with this turn, even if the next one starts at once. */
  signal: AbortSignal
  /** The narrower of the query mode and the current setting. */
  mode: string
  /**
   * The modes of the driver of the thread, with their rank. Null when the
   * runner made no driver for the thread.
   */
  modes: DriverModes | null
  /** The parent of the thread, or null for a thread of the owner. */
  parent: string | null
}

/** The mode of a thread, as the child thread tools compare it. */
export type ThreadMode = {
  modes: DriverModes | null
  /** The setting of the thread, for its next turn. */
  setting: string
  /** The mode that the turn that runs started in, or null. */
  running: string | null
}

/** The part of the runner core that the tools read and drive. */
export type ToolRunner = {
  /** The id of the runner. */
  readonly id: string
  /** The summary of each thread, the newest first. */
  threads(): ThreadSummary[]
  /** The state of a thread, or null. */
  state(thread: string): ThreadState | null
  /** The whole log of a thread, archived ones too, or null. */
  log(thread: string): Entry[] | null
  /**
   * Does one command in process. Only this path may carry `from`: the app
   * socket refuses it (tools for threads spec 5.8).
   */
  command(command: Command): Promise<Receipt>
  /** The modes and the models of the driver of a thread, or null. */
  driver(
    thread: string,
  ): { modes: DriverModes; models: readonly DriverChoice[] } | null
  /** The mode of a thread, or null for a thread that the runner lacks. */
  modeOf(thread: string): ThreadMode | null
  /**
   * Asks the owner with an approval card in the thread, during its turn.
   * It rejects when the turn ends first.
   */
  ask(
    thread: string,
    turn: string,
    request: ApprovalAsk,
  ): Promise<ApprovalReply>
  /** Calls the listener after each change of the list. Gives back the stop. */
  watch(listener: () => void): () => void
  /** The waits, the notices and the chains of the child threads. */
  children: Children
}

export type ToolContext = {
  caller: Caller
  runner: ToolRunner
  /** Aborts when the agent drops the request or the calling turn ends. */
  signal: AbortSignal
  /**
   * The id of the tool call that the agent gave, or null. A cause id of an
   * act of the tool comes from it, so a retry of the call gets the first
   * receipt (rule 8).
   */
  toolUseId: string | null
}

/** What a tool gives the agent: JSON, or an error sentence. */
export type ToolResult =
  | { ok: true; value: unknown }
  | { ok: false; message: string }

export type ThreadTool<Input extends z.ZodObject = z.ZodObject> = {
  /** The name inside its server: `list` of `thread.list`. */
  name: string
  description: string
  input: Input
  /**
   * True for a tool that changes something. The narrowest mode of the
   * driver refuses it (spec section 5.4).
   */
  changes: boolean
  /**
   * True for a tool that a child thread does not get: it is not in the
   * `tools/list` of a child (spec 5.6, the depth limit).
   */
  parentsOnly?: boolean
  handler(input: z.infer<Input>, context: ToolContext): Promise<ToolResult>
}

/** Keeps the type of the input of one tool. */
export function defineTool<Input extends z.ZodObject>(
  tool: ThreadTool<Input>,
): ThreadTool {
  return tool as unknown as ThreadTool
}

export const ok = (value: unknown): ToolResult => ({ ok: true, value })
export const fail = (message: string): ToolResult => ({ ok: false, message })
