import { assertToolName, type ToolName } from "@jrnxf/agents/chat/protocol"

import type {
  ApprovalPullRequest,
  AttachmentRef,
  CheckEvent,
  FileChange,
  Json,
} from "@jrnxf/agents/chat/protocol"
import type { z } from "zod"

import type { NetworkLevel } from "../sandbox/network"
import type { CommandStatus, ExecLimits } from "../sandbox/types"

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

/** A reminder that a run sets with the remind tool (reminders spec 4.7). */
export type ToolReminderRequest = {
  kind: "push" | "wake"
  /** ISO 8601 with an offset, or a duration from now such as `2d`. */
  at: string
  text: string
  /** Push only. */
  url?: string
  /** Wake only. */
  input?: Json
  /** Wake only. */
  note?: string
  /**
   * A second set with the same key in this run, or in a retry or a
   * follow-up of it, returns the first reminder.
   */
  dedupeKey: string
}

export type ToolReminder = {
  id: string
  kind: "push" | "wake"
  fireAt: Date
  /** Not pending when a replay finds a reminder that ended. */
  status: "pending" | "fired" | "cancelled" | "missed" | "failed"
}

// The reminders of the run (reminders spec 4.3). The platform fixes the run
// and its agent, so a wake can start only the agent of the run.
export type ToolReminders = {
  /** Sets a reminder. Throws ToolError with what to change. */
  set: (request: ToolReminderRequest) => Promise<ToolReminder>
  /** The reminder of this run (or its retries) with the key, or null. */
  find: (dedupeKey: string) => Promise<ToolReminder | null>
}

/** A report of a finding as `findings.report` takes it (findings spec 5.7). */
export type ToolFindingReport = {
  kind: string
  repository?: string
  signature: string
  title: string
  pullRequest?: number
  commit?: string
  url?: string
  detail?: string
}

export type ToolFindingState = "open" | "known" | "fixed"

/** What a report did to its finding (findings spec 5.3). */
export type ToolFindingOutcome = "new" | "repeat" | "reopened"

export type ToolFinding = {
  id: string
  kind: string
  repository: string | null
  signature: string
  title: string
  state: ToolFindingState
  count: number
  firstSeenAt: Date
  lastSeenAt: Date
  stateNote: string | null
  link: string | null
}

export type ToolFindingSighting = {
  runId: string
  agentId: string
  seenAt: Date
  outcome: ToolFindingOutcome
  pullRequest: number | null
  commit: string | null
  url: string | null
  detail: string | null
}

export type ToolFindingFilter = {
  kind?: string
  repository?: string
  states: ToolFindingState[]
  limit: number
}

export type ToolFindingUpdate = {
  state?: ToolFindingState
  note?: string
  link?: string
}

// The findings of the platform, seen from one run (findings spec 5.7). The
// platform fixes the run and its agent, so a sighting names only this run.
export type ToolFindings = {
  /** Reports a finding for this run. Throws ToolError with what to change. */
  report: (
    report: ToolFindingReport,
  ) => Promise<{ finding: ToolFinding; outcome: ToolFindingOutcome }>
  /**
   * The finding of the key of a report, when this run has a sighting of it,
   * or null. Throws ToolError for a report that the check refuses.
   */
  reported: (
    report: ToolFindingReport,
  ) => Promise<{ finding: ToolFinding; outcome: ToolFindingOutcome } | null>
  /** The findings, each with its newest sightings, newest first. */
  list: (
    filter: ToolFindingFilter,
  ) => Promise<{ finding: ToolFinding; sightings: ToolFindingSighting[] }[]>
  /** Changes a finding. Throws ToolError with what to change. */
  update: (id: string, update: ToolFindingUpdate) => Promise<ToolFinding>
}

// The sandbox of the run (M4 6.4). The platform fixes the run, so a tool can
// reach no other run's sandbox. The platform makes, stops and removes it.
export type ToolSandbox = {
  /** `limits.commandSec` of the run profile: the longest time of one command. */
  commandSec: number
  exec: (callId: string, command: string, limits: ExecLimits) => Promise<void>
  status: (callId: string) => Promise<CommandStatus>
  /** Kills the command of one call, so no process of it keeps running. */
  kill: (callId: string) => Promise<void>
  readFile: (path: string, maxBytes?: number) => Promise<Uint8Array | undefined>
  writeFile: (path: string, bytes: Uint8Array) => Promise<void>
  /** The repository of the run. Absent in a test with a sandbox alone. */
  repository?: ToolRepository
  /**
   * The network level of this start of the sandbox (M4 6.15). A tool that
   * gives private data reads it: on `full`, the sandbox has a way out.
   * Absent in a test with a sandbox alone.
   */
  network?: NetworkLevel
  /**
   * The chat of the run, for chat.show. Absent in a test with a sandbox
   * alone, and in a service with no attachment store.
   */
  chat?: ToolChat
  /**
   * The check of the repository, from the approved run profile of the run
   * (run profile spec 3.5). Absent when the run has no approved profile, or
   * a profile with no check.
   */
  check?: ToolCheck
}

/** One step of the check of a run profile. */
export type ToolCheckStep = { name: string; run: readonly string[] }

/** The memory record of the sandbox that a check step reads. */
export type ToolCheckMemory = { oomKills: number; peakBytes: number | null }

/**
 * The check of the repository of a run, as `check.run` and the gate of
 * `pr.open` see it (run profile spec 3.5). The service fixes the steps from
 * the approved profile, so a run cannot change them.
 */
export type ToolCheck = {
  steps: readonly ToolCheckStep[]
  /** The paths that the steps depend on (`checkFiles` of the profile). */
  files: readonly string[]
  /** The memory record of the sandbox, or null when it cannot be read. */
  memory(): Promise<ToolCheckMemory | null>
  /** Writes the check block of one call into the transcript of the run. */
  record(block: Omit<CheckEvent, "type">): Promise<void>
  /** The checks of the gate of pr.open that failed in this run so far. */
  refusals(): Promise<number>
}

/** A file of the sandbox that a tool shows to the owner. */
export type ShownFile = {
  /** The name that the transcript shows: the last part of the path. */
  name: string
  bytes: Uint8Array
  /** The call that shows it. The transcript shows the file there. */
  toolUseId: string
  caption: string | null
}

/**
 * The chat of a run, as a tool sees it. The service fixes the run, so a tool
 * shows a file only in the chat of its own run.
 */
export type ToolChat = {
  /**
   * Stores the file as an attachment of the chat, and records an event of
   * the run with its reference. Throws a ToolError, with the reason and the
   * limit, for a file that the limits refuse: then nothing is stored.
   */
  show(file: ShownFile): Promise<AttachmentRef>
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

/** The mode of `pr.open` (interactive session 5.8). */
export type PullRequestMode = "create" | "update"

/**
 * What the service last wrote on GitHub for the chat of a run, from its
 * workspace row (interactive session 5.8).
 */
export type GitHubRecord = {
  /** The repository of the chat. */
  repository: string
  branch: string
  /** The number of the pull request of the chat, or null. */
  pullRequest: number | null
  /** The commit on GitHub that the service last wrote, or null. */
  branchHead: string | null
  /** The imported commit of the mirror whose tree `branchHead` holds. */
  pushedCommit: string | null
}

/**
 * What a card of `pr.open` binds to, besides the commit: the mode, and the
 * GitHub record of the chat when the card was made. The handler refuses the
 * call when the record changed.
 */
export type PullRequestTarget = {
  mode: PullRequestMode
  repository: string
  branch: string
  branchHead: string | null
  pullRequest: number | null
}

/** One run of the handler of a call: the call id and its attempt. */
export type CallAttempt = { toolUseId: string; attempt: number }

/**
 * The result of `pr.open`. `note` says what the model must know. `action`
 * says what the call did: `opened` a pull request, or `updated` an open one
 * with a commit. A call that wrote nothing, a pull request that closed or
 * merged around the write, and the result of a reconcile after a crash have
 * none.
 */
export type PullRequestResult = {
  url: string
  note?: string
  action?: "opened" | "updated"
}

/** A pull request as `pr.open` checks it. */
export type PullRequestState = {
  number: number
  url: string
  /** `open`, `closed` or `merged`. */
  state: "open" | "closed" | "merged"
  /** The head branch of the pull request. */
  head: string
  /**
   * The head commit of the pull request. GitHub keeps it at the merge of a
   * merged pull request. Null when the answer has none.
   */
  headCommit: string | null
}

/**
 * The repository of a run with a workspace, as the service sees it (M4 6.7,
 * interactive session 5.8). The service fixes the repository, the branch and
 * the ticket, so a tool can choose none of them. Nothing here runs a git
 * command in the workspace.
 */
export type ToolRepository = {
  /** `owner/name` on GitHub: the repository of the chat. */
  name: string
  /** The branch of the chat. */
  branch: string
  /** The ticket of a ticket run, from the claim. */
  ticket: { issue: number; attempt: number } | null
  /** The base commit of the clone. */
  baseCommit: string
  /** The GitHub record of the chat, read again from the workspace row. */
  record(): Promise<GitHubRecord>
  /**
   * Steps 2 and 3: takes a bundle of the work into the mirror. The list of
   * files is the diff from `from`, or from the base commit when it is null.
   */
  receive(
    callId: string,
    bundle: Uint8Array,
    from: string | null,
    signal?: AbortSignal,
  ): Promise<Received>
  /**
   * The work of one commit that an earlier receive of the run imported,
   * diffed as `receive` does. Reads only the mirror, never the workspace.
   * Throws a ToolError when the mirror has no such commit, or when it does
   * not descend from the base.
   */
  imported(
    commit: string,
    from: string | null,
    signal?: AbortSignal,
  ): Promise<Received>
  /**
   * The patch of each file of the work, for the review of the card, with
   * the caps of `changeLimits` (platform/repo/mirror.ts). Reads only the
   * mirror.
   */
  changes(work: Received, signal?: AbortSignal): Promise<FileChange[]>
  /**
   * Fetches one more ref of the repository from GitHub into the mirror, then
   * its commits after the base commit into the clone in the sandbox, under
   * `to` (repo.fetch_ref). `source` is a full ref name, such as
   * `refs/heads/<branch>`. Returns its commit. Throws a ToolError when
   * GitHub has no such ref, or when it is over the bundle limits.
   */
  fetchRef(source: string, to: string, signal?: AbortSignal): Promise<string>
  /** The default branch of the repository on GitHub. */
  baseBranch(): Promise<string>
  /** Reads a pull request of the repository. */
  pullRequest(number: number): Promise<PullRequestState>
  /**
   * After the pull request of the chat merged or closed (interactive session
   * 5.8): moves the chat to a new branch on the head of the default branch,
   * with no write to GitHub, and throws the ToolError that tells the model
   * how to rebase its work there. A ticket run only throws.
   */
  renew(pull: PullRequestState, signal?: AbortSignal): Promise<never>
  /**
   * The head commit of the branch of the chat on GitHub and its tree, or null
   * with no branch.
   */
  branchHead(): Promise<{ commit: string; tree: string } | null>
  /**
   * The create mode: creates the branch with one commit of the work, records
   * it, and opens the pull request. It never moves a branch that exists. The
   * signal stops it only before the branch is made: from there the writes run
   * to their end, each one with its own time limit (M4 6.7).
   */
  openPullRequest(
    work: Received,
    text: PullRequestText,
    call: CallAttempt,
    signal?: AbortSignal,
  ): Promise<PullRequestResult>
  /**
   * The update mode, steps 4 to 10 of interactive session 5.8: moves the
   * branch of the chat by one commit from the head of `target`, and opens
   * the pull request when the chat has none. The signal stops it only before
   * the first write.
   */
  updatePullRequest(
    work: Received,
    text: PullRequestText,
    call: CallAttempt,
    target: PullRequestTarget,
    signal?: AbortSignal,
  ): Promise<PullRequestResult>
  /**
   * The reconcile of one call attempt after a crash. It returns the result
   * when the call took effect, and null when it wrote nothing. It throws a
   * ReconcileError with the reason when the branch holds a commit that the
   * call did not write, and any other error when the result is not known.
   */
  reconcile(call: CallAttempt): Promise<PullRequestResult | null>
}

/**
 * An approval view throws this when the call needs no card: its result is
 * known, and it would write nothing. The model gets the message, and no
 * handler runs (interactive session 5.8 step 2).
 */
export class KnownResult extends Error {
  constructor(message: string) {
    super(message)
    this.name = "KnownResult"
  }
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
  /**
   * The call. `attempt` counts the runs of its handler: a rerun after a
   * crash is the next one. Tests can leave it out.
   */
  toolCall: { id: string; attempt?: number }
  /**
   * The approval of the owner behind this call, as the service found it in
   * its own records, also when a repeat has a new id. Set only for a tool
   * with the rule `ask`. A handler of such a tool must refuse to run when it
   * is absent: the call can come from a process in the sandbox with no hook
   * before it (M4 6.4).
   */
  approvedCall?: ApprovedCall
  store: ToolStore
  /** Absent where the service gives a run no reminders (a runner test). */
  reminders?: ToolReminders
  /** Absent where the service gives a run no findings (a runner test). */
  findings?: ToolFindings
  /** Absent for an agent with no `workspace`. */
  sandbox?: ToolSandbox
  /**
   * Aborts when the service stops for a deploy. A reconcile that waits for
   * a command stops its wait, and the next start checks the call again.
   */
  signal?: AbortSignal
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
  /**
   * The target that the card binds to, as the view gave it, or null. The
   * handler of `pr.open` refuses a call when its target changed.
   */
  target?: Readonly<Record<string, unknown>> | null
  /**
   * The note of the owner with the answer, or null. `owner.ask` gives it to
   * the model as the answer.
   */
  note?: string | null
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
  /**
   * What else the card binds to, such as the branch and the pull request of
   * `pr.open` (interactive session 5.8). The approval row keeps it, and the
   * handler gets it in `approvedCall`.
   */
  target?: Readonly<Record<string, unknown>>
  /**
   * The files that the call changes, with a patch for each, for the review
   * view of the card. Any tool may attach them.
   */
  changes?: readonly FileChange[]
  /** The pull request of a `pr.open` card, for the head of the card. */
  pullRequest?: ApprovalPullRequest
}

export type ToolDefinition<S extends z.ZodType, Output> = {
  name: string
  description: string
  effect: ToolEffect
  // The tool works in the sandbox of the run, so only an agent with a
  // `workspace` can take it (M4 7).
  needsSandbox?: boolean
  // Each call needs an approved card, so an agent cannot give the tool the
  // "auto" policy. Its handler reads the approved card. The one exception is
  // `pr.open` of a ticket run on a repository that the tickets trigger
  // clears: the service approves that card (ticket loop spec 5.5).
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
    context: ToolContext,
  ) => ApprovalView | Promise<ApprovalView>
  // Runs after a crash for a write call that has a start record and no
  // result. It returns the result of the earlier call, or null when the call
  // did not take effect.
  reconcile?: (
    context: ToolContext & { input: z.output<S> },
  ) => NoInfer<Output> | null | Promise<NoInfer<Output> | null>
  // Errors go back to the model as a tool result and do not fail the step.
  returnErrors?: boolean
  handler: (
    input: z.output<S>,
    context: ToolContext,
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
    context: ToolContext,
  ) => ApprovalView | Promise<ApprovalView>
  reconcile?: (context: ToolContext & { input: never }) => unknown
  returnErrors: boolean
  handler: (input: never, context: ToolContext) => unknown
}>

export function defineTool<S extends z.ZodType, Output>(
  definition: ToolDefinition<S, Output>,
): Tool<S, Output> {
  assertToolName(definition.name)
  return Object.freeze({
    ...definition,
    name: definition.name,
    returnErrors: definition.returnErrors ?? false,
  })
}
