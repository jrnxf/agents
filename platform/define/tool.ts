import type { z } from "zod"

import type { Json } from "../runtime/events"
import type { CommandStatus, ExecLimits } from "../sandbox/types"
import { assertToolName, type ToolName } from "./names"

export type ToolEffect = "read" | "write"

/**
 * How the UI shows the result of a tool, and its live output (M4 8, D18).
 * The UI picks the block from this field, never from the name of the tool.
 * The default is "text".
 */
export type ToolOutput = "text" | "terminal" | "diff"

// One entry of the key-value store of an agent.
export type StoreEntry = { key: string; value: Json; updatedAt: Date }

// The key-value store of the agent of the run (spec 6). The platform fixes the
// agent, so a tool can reach no other agent's keys.
export type ToolStore = {
  get: (key: string) => Promise<StoreEntry | null>
  set: (key: string, value: Json) => Promise<void>
}

// The sandbox of the run (M4 6.4). The platform fixes the run, so a tool can
// reach no other run's sandbox. The platform makes, stops and removes it.
export type ToolSandbox = {
  /** `workspace.limits.commandSec`: the longest time one command may take. */
  commandSec: number
  exec: (callId: string, command: string, limits: ExecLimits) => Promise<void>
  status: (callId: string) => Promise<CommandStatus>
  readFile: (path: string, maxBytes?: number) => Promise<Uint8Array | undefined>
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>
  /** The repository of the run. Absent in a test with a sandbox alone. */
  repository?: ToolRepository
}

/** A file that a branch changed, from the diff of the service in the mirror. */
export type ChangedFile = {
  path: string
  /** A rename is a delete and an add (`--no-renames`). */
  status: "added" | "modified" | "deleted" | "type_changed"
  /** The mode after the change (`100644`, `100755` or `120000`). Null for a delete. */
  mode: string | null
  /** The blob after the change. Null for a delete. */
  blob: string | null
  /** The lines added and removed. Null for a binary file. */
  added: number | null
  removed: number | null
}

/** The work of a run as the mirror of the service holds it (M4 6.7 step 3). */
export type Received = {
  base: string
  head: string
  /** The trees of the base and of the head commit. */
  baseTree: string
  headTree: string
  files: ChangedFile[]
}

/** The text of a pull request, from the model. */
export type PullRequestText = { title: string; body: string }

/**
 * The repository of a run with a workspace, as the service sees it (M4 6.7).
 * The service fixes the repository, the branch and the ticket, so a tool can
 * choose none of them. Nothing here runs a git command in the workspace.
 */
export type ToolRepository = {
  /** `owner/name` on GitHub. */
  name: string
  /** The branch that `pr.open` creates. */
  branch: string
  /** The ticket of a ticket run, from the claim. */
  ticket: { issue: number; attempt: number } | null
  /** The base commit of the clone. */
  baseCommit: string
  /** Steps 2 and 3: takes a bundle of the work into the mirror. */
  receive(
    callId: string,
    bundle: Uint8Array,
    signal?: AbortSignal
  ): Promise<Received>
  /**
   * The work of one commit that an earlier receive of the run imported.
   * Reads only the mirror, never the workspace. Throws a ToolError when the
   * mirror has no such commit, or when it does not descend from the base.
   */
  imported(commit: string, signal?: AbortSignal): Promise<Received>
  /**
   * Steps 4 and 5: creates the branch with one commit of the work, and opens
   * the pull request. It never moves a branch that exists. The signal stops
   * it only before the branch is made: from there the writes run to their
   * end, each one with its own time limit, so a stop never leaves a branch
   * with no pull request (M4 6.7).
   */
  openPullRequest(
    work: Received,
    text: PullRequestText,
    signal?: AbortSignal
  ): Promise<{ url: string }>
  /** The pull request from the branch, or null when there is none. */
  findPullRequest(signal?: AbortSignal): Promise<{ url: string } | null>
  /** True when the branch of the run exists on GitHub. */
  hasBranch(): Promise<boolean>
}

/** The limits of the workspace that a tool can read with no sandbox. */
export type ToolLimits = Pick<ToolSandbox, "commandSec">

/**
 * A handler throws this when the model can act on the failure, such as a text
 * that is not in a file. The model gets the whole message as an error result,
 * and the run goes on. Every other throw is a failure of the call, which
 * `returnErrors` rules.
 */
export class ToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ToolError"
  }
}

/**
 * A reconcile throws this when it could not check the call, for a failure
 * that would also fail its handler, such as a failure of the sandbox. The
 * call then fails as the handler would have, and no owner is asked (M4 6.5).
 * Every other throw of a reconcile means that the result is not known.
 */
export class ReconcileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ReconcileError"
  }
}

// A later task adds the logger.
export type ToolContext = {
  /** The number is the run number of the agent, when the caller knows it. */
  run: { id: string; number?: number }
  agent: { id: string }
  toolCall: { id: string }
  /**
   * The approval of the owner behind this call, as the service found it in
   * its own records, also when a repeat has a new id. Set only for a tool
   * with the rule `ask`. A handler of such a tool must refuse to run when it
   * is absent: the call can come from a process in the sandbox with no hook
   * before it (M4 6.4).
   */
  approvedCall?: ApprovedCall
  store: ToolStore
  /** Absent for an agent with no `workspace`. */
  sandbox?: ToolSandbox
  /**
   * Aborts when the service stops for a deploy. A reconcile that waits for
   * a command stops its wait, and the next start checks the call again.
   */
  signal?: AbortSignal
  /**
   * Sends output while the call runs (M4 6.4). The chunks go to live
   * clients, like text deltas, and not into the event log. The result of the
   * call is still what the model gets. A chunk after the call ended is lost.
   */
  emit?: (chunk: string) => void
}

export type ApprovalField = { label: string; value: string }

/** The approved card of an `ask` call (M4 6.4, 6.7). */
export type ApprovedCall = {
  /** The call id of the card, which can differ from the id of the call. */
  toolUseId: string
  /** The input of the call that made the card, without `reason`. */
  input: Readonly<Record<string, unknown>>
  /** The commit that the card binds to, or null when it names none. */
  commit: string | null
}

// What the approval card shows. The model supplies the reason, not the tool.
export type ApprovalView = {
  question: string
  effect: string
  fields: readonly ApprovalField[]
  body?: string
  /**
   * The full SHA of the commit that the service imported for the card. The
   * approval row keeps it, and the handler gets it in `approvedCall`.
   */
  commit?: string
}

export type ToolDefinition<S extends z.ZodType, Output> = {
  name: string
  description: string
  effect: ToolEffect
  // The tool works in the sandbox of the run, so only an agent with a
  // `workspace` can take it (M4 7).
  needsSandbox?: boolean
  // Each call needs an answer of the owner, so an agent cannot give the tool
  // the "auto" policy. Its handler reads the approved card.
  alwaysAsk?: boolean
  output?: ToolOutput
  /**
   * The time limit of one call, in seconds, for the time bar of the live
   * view (M4 8, E2). The tool enforces the limit itself. This only tells the
   * UI, so it must give the value that the handler uses.
   */
  limitSec?: (input: z.output<S>, limits: ToolLimits) => number
  // The env variables that the tool cannot work without. When one is not set,
  // the service marks the agent as broken and starts no run of it.
  requires?: readonly string[]
  input: S
  // The view of the approval card. It may read the sandbox of the run. A
  // throw fails the call, and no card opens (M4 6.4).
  approval?: (
    input: z.output<S>,
    context: ToolContext
  ) => ApprovalView | Promise<ApprovalView>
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
  needsSandbox?: boolean
  alwaysAsk?: boolean
  output?: ToolOutput
  limitSec?: (input: never, limits: ToolLimits) => number
  requires?: readonly string[]
  input: z.ZodType
  approval?: (
    input: never,
    context: ToolContext
  ) => ApprovalView | Promise<ApprovalView>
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
