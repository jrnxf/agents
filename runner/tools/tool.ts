// The type of a thread tool (tools for threads spec, section 5.1): a zod
// input, a description, a handler that takes the context of the calling
// thread, and a mark for a tool that changes something. No transport and no
// driver code: the tool server of `runner/mcp/` serves these.

import type {
  ChatShowEvent,
  Command,
  Entry,
  GithubSignIn,
  PrLinkEvent,
  Receipt,
  ThreadState,
  ThreadSummary,
} from "@jrnxf/agents/chat/protocol"
import type { z } from "zod"

import type { StoredAttachment } from "../attachments/store"
import type { Children } from "../core/children"
import type { GithubClient, PullRequestRead } from "../github/client"
import type {
  ApprovalAsk,
  ApprovalReply,
  DriverChoice,
  DriverModes,
} from "../queue/types"
import type { StoredPullRequest } from "../store/store"

/** The MCP paths of the tool server. Each one is one MCP server. */
export const TOOL_SERVERS = ["thread", "pr", "chat"] as const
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

/** The pull requests of the threads, for the `pr` tools (spec 5.9). */
export type PullRequestAccess = {
  /** The GitHub client of the runner: `gh` with the owner's sign-in. */
  github: GithubClient
  /** The sign-in of the last check, or undefined before the first one. */
  signIn(): GithubSignIn | undefined
  /** The pull request rows of a thread, oldest link first. */
  rows(thread: string): StoredPullRequest[]
  /**
   * Links a pull request to a thread: the `pr.link` entry and the row in
   * one step. False when the thread has it already or is gone.
   */
  link(
    thread: string,
    event: PrLinkEvent,
    read: PullRequestRead,
  ): Promise<boolean>
  /** Asks the watch to read the pull requests of a thread at once. */
  poke(thread: string): void
}

/** What `chat.show` needs of the runner (runner spec 5.10). */
export type ShowAccess = {
  /**
   * Where the thread may show a file from. `cwd` is where its agent works,
   * which a relative path starts at. `roots` are the folders whose files it
   * may show: the folder of its place, and the folder of its copies when
   * that is a real folder at its own path (spec 5.9). `data` is the data
   * folder of the runner: a folder that holds it is no root.
   */
  folders(
    thread: string,
  ): Promise<{ cwd: string; roots: string[]; data: string }>
  /** Stores bytes with the limits of an upload (`AttachmentStore.put`). */
  put(
    body: ReadableStream<Uint8Array> | Uint8Array,
    name: string,
  ): Promise<StoredAttachment>
  /** Removes the bytes of a put whose show did not commit (`discard`). */
  discard(stored: StoredAttachment): Promise<boolean>
  /**
   * Writes the `chat.show` entry in the turn and holds its file for the
   * thread, in one step. False when the turn ended or the thread is gone.
   */
  record(thread: string, turn: string, event: ChatShowEvent): Promise<boolean>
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
  /** A queued message of the thread starts a turn later (ThreadHost). */
  startsLater(thread: string): boolean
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
  /** The pull requests, or null for a runner with no GitHub client. */
  pulls: PullRequestAccess | null
  /** The files that a thread shows to the owner. */
  shows: ShowAccess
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
   * The narrowest mode refuses both kinds of change. "approval" also
   * requires the owner to approve each call in every other mode.
   */
  changes: boolean | "approval"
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
