// The parts of approvals (spec 5.7) that the executor needs: the match of a
// repeat call, the view of an approval, the decider of a stream, and the
// first message of a resume. The answer of the owner is in
// platform/controls/approvals.ts.

import { z } from "zod"

import {
  listApprovals,
  storeServiceApproval,
  takeAnswer,
  takenAnswer,
  type ApprovalRecord,
  type NewApproval,
} from "../db/approvals"
import { getToolCall } from "../db/ledger"
import { readPendingNotes } from "../db/runs"
import { createAgentStore } from "../db/store"
import {
  KnownResult,
  type Agent,
  type ApprovalView,
  type ApprovedCall,
  type ToolContext,
  type ToolName,
  type ToolFindings,
  type ToolReminders,
  type ToolSandbox,
} from "../define"
import { opensPullRequestWithoutCard } from "../define/triggers"
import { shortMessage, type CallApprovals } from "../runtime/ledger"
import { policyDecision } from "../runtime/policy"
import { checkLimits } from "../tools/check"
import { ownerAskName, ownerSkipText } from "../tools/owner"

import type { Json, JsonObject } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { MapperState } from "../runtime/map-events"
import type { ToolCall, ToolDecider, ToolDecision } from "../runtime/runner"

/** The input without the `reason` that the platform adds to `ask` tools. */
export function withoutReason(input: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries(input).filter(([key]) => key !== "reason"),
  )
}

function reasonOf(input: JsonObject): string | null {
  return typeof input.reason === "string" ? input.reason : null
}

function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).toSorted()
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key] ?? null)}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

/**
 * The match key of a call. On a resume the model writes a new `reason`, so
 * the key leaves it out. The keys are sorted, so the order of the input
 * fields does not matter.
 */
export function matchKey(input: JsonObject): string {
  return canonical(withoutReason(input))
}

// The tool that opens the pull request of a run (M4 6.7).
const pullRequestTool = "pr.open"

// The tool whose answer is its result, not a line of the resume.
const ownerQuestionTool = ownerAskName

function fieldValue(value: Json): string {
  return typeof value === "string" ? value : JSON.stringify(value)
}

/** What a call of a run needs beyond the store, to run code of its tool. */
export type CallScope = {
  /** The run number of the agent, when the caller knows it. */
  runNumber?: number
  /** The sandbox of the run, for an agent with a workspace. */
  sandbox?: ToolSandbox
  /** The reminders of the run, for remind (reminders spec 4.3). */
  reminders?: ToolReminders
  /** The findings of the run, for the findings tools (findings spec 5.7). */
  findings?: ToolFindings
  /** Aborts when the service stops for a deploy. */
  signal?: AbortSignal
  /**
   * True for a ticket run (ticket loop spec 5.3). Its `pr.open` call opens
   * the pull request with no card on a repository that the tickets trigger
   * clears (spec 5.5).
   */
  ticketRun?: boolean
  /**
   * True for a run that a person started (interactive session 5.1). No
   * person reads an unattended run, so its `owner.ask` call gets the skip
   * at once, and the run never waits for an answer that no one gives.
   */
  interactive?: boolean
}

/** The context of a call for the code of its tool. */
export function callContext(
  db: Db,
  agent: Agent,
  call: { runId: string; toolUseId: string; attempt?: number },
  scope: CallScope,
): ToolContext {
  return {
    run: { id: call.runId, number: scope.runNumber },
    agent: { id: agent.id },
    toolCall: {
      id: call.toolUseId,
      ...(call.attempt === undefined ? {} : { attempt: call.attempt }),
    },
    store: createAgentStore(db, agent.id),
    ...(scope.reminders === undefined ? {} : { reminders: scope.reminders }),
    ...(scope.findings === undefined ? {} : { findings: scope.findings }),
    ...(scope.sandbox === undefined ? {} : { sandbox: scope.sandbox }),
    ...(scope.signal === undefined ? {} : { signal: scope.signal }),
  }
}

// The view of a tool with no approval view: the tool name, its description,
// and one field for each top-level input field.
function plainView(agent: Agent, call: ToolCall): ApprovalView {
  const tool = agent.tools.find((candidate) => candidate.name === call.toolName)
  return {
    question: `Allow ${call.toolName}?`,
    effect: tool?.description ?? "",
    fields: Object.entries(withoutReason(call.input)).map(([label, value]) => ({
      label,
      value: fieldValue(value),
    })),
  }
}

/**
 * What the card of a call shows. A tool with no approval view, or an input
 * that does not fit the tool, gets the plain view. A view that throws
 * rejects: no other view stands in for it, because the plain view shows the
 * words of the model and not what the call does (M4 6.4).
 */
export async function approvalView(
  agent: Agent,
  call: ToolCall,
  context: ToolContext,
): Promise<ApprovalView> {
  const tool = agent.tools.find((candidate) => candidate.name === call.toolName)
  if (tool?.approval === undefined) return plainView(agent, call)
  const parsed = tool.input.safeParse(withoutReason(call.input))
  if (!parsed.success) return plainView(agent, call)
  // The view takes the parsed input of its own tool, as the handler does.
  const view = await tool.approval(parsed.data as never, context)
  return {
    question: view.question,
    effect: view.effect,
    fields: view.fields.map((field) => ({ ...field })),
    body: view.body,
    ...(view.commit === undefined ? {} : { commit: view.commit }),
    ...(view.target === undefined ? {} : { target: view.target }),
    ...(view.changes === undefined ? {} : { changes: view.changes }),
    ...(view.pullRequest === undefined
      ? {}
      : { pullRequest: view.pullRequest }),
  }
}

/**
 * The approvals that the deferred calls of one stream open. `views` holds
 * the view of each call, by its call id, as the decider of the stream made
 * it.
 */
export function newApprovals(
  calls: ToolCall[],
  views: ReadonlyMap<string, ApprovalView>,
): NewApproval[] {
  const byKey = new Map<string, NewApproval>()
  for (const call of calls) {
    const key = `${call.toolName}\n${matchKey(call.input)}`
    const view = views.get(call.toolUseId)
    if (view === undefined) {
      throw new Error(`The call ${call.toolUseId} has no approval view.`)
    }
    const known = byKey.get(key)
    // Calls that cannot be told apart share one answer (spec 5.7). The row
    // shows the last of them.
    byKey.set(key, {
      toolName: call.toolName,
      toolUseId: call.toolUseId,
      input: withoutReason(call.input),
      matchKey: matchKey(call.input),
      reason: reasonOf(call.input),
      question: view.question,
      effect: view.effect,
      fields: [...view.fields],
      body: view.body ?? null,
      commit: view.commit ?? null,
      target: (view.target ?? null) as JsonObject | null,
      changes: view.changes ?? null,
      pullRequest: view.pullRequest ?? null,
      calls: (known?.calls ?? 0) + 1,
    })
  }
  return [...byKey.values()]
}

// The longest text of a KnownResult deny: the output end of a failed check
// step, plus room for its step lines.
const maxKnownChars = checkLimits.outputChars + 4_000

/** A KnownResult text for the model, cut at maxKnownChars with a marker. */
export function cappedReason(text: string): string {
  if (text.length <= maxKnownChars) return text
  return `${text.slice(0, maxKnownChars)}\n[cut: ${text.length - maxKnownChars} more characters]`
}

/** The text that the model gets for a denied call. */
export function denyReason(note: string | null, toolName?: string): string {
  // A denied question is a question that the owner skipped.
  if (toolName === ownerQuestionTool) return ownerSkipText(note)
  return note === null
    ? "The owner denied this call."
    : `The owner denied this call. Note from the owner: ${note}`
}

/**
 * The decider of a stream: the policy of the agent, then the answers of the
 * owner. Each answer is used one time for each call it covers. A call with
 * no answer defers and gets a new approval.
 *
 * A call id that the ledger has was allowed before: the ledger writes a
 * call only after its decider allowed it. A resume after a crash can replay
 * that call, and its answer is used up, so without this check the owner
 * would get a second approval for one call. The ledger then gives the
 * replay the recorded or settled result, and the handler does not run.
 *
 * The decider makes the view of each call that it defers, and puts it in
 * `views`. So a view that throws fails its call: the model gets the reason
 * as a deny, and no card opens. A call with an answer gets no new view. A
 * view that a stop of `scope.signal` cut off defers with no view: the run
 * stops, and the next start asks about the call again.
 */
export function approvalDecider(
  db: Db,
  agent: Agent,
  runId: string,
  scope: CallScope = {},
  views: Map<string, ApprovalView> = new Map(),
  approvedCalls = new Map<string, ApprovedCall>(),
): ToolDecider {
  return async (call, options) => {
    const policy = policyDecision(agent, call.toolName)
    if (policy.decision === "allow") return policy
    // An unattended run has no one to answer a question. The tool is not
    // offered there, so only a model that names it anyway gets here.
    if (call.toolName === ownerQuestionTool && scope.interactive !== true) {
      return { decision: "deny", reason: ownerSkipText(null) }
    }
    if ((await getToolCall(db, runId, call.toolUseId)) !== null) {
      return { decision: "allow" }
    }
    const answer = await takeAnswer(db, runId, {
      toolName: call.toolName,
      matchKey: matchKey(call.input),
      toolUseId: call.toolUseId,
    })
    if (answer !== null) {
      if (answer.state !== "approved") {
        return {
          decision: "deny",
          reason: denyReason(answer.note, call.toolName),
        }
      }
      approvedCalls.set(call.toolUseId, approvedOf(answer))
      return { decision: "allow" }
    }
    // The view runs the gate of pr.open, the whole check, so the hook can
    // pass its time. Its signal stops the check then.
    const hook = options?.signal
    const signal =
      hook === undefined
        ? scope.signal
        : scope.signal === undefined
          ? hook
          : AbortSignal.any([scope.signal, hook])
    const context = callContext(
      db,
      agent,
      { runId, toolUseId: call.toolUseId },
      { ...scope, ...(signal === undefined ? {} : { signal }) },
    )
    // `claude` denied the call when its hook passed its time, so a late
    // view must open no card and approve nothing.
    const late: ToolDecision = {
      decision: "deny",
      reason: `The check of ${call.toolName} took longer than the hook waits.`,
    }
    let view: ApprovalView
    try {
      view = await approvalView(agent, call, context)
    } catch (error) {
      // A stop for a deploy or a passed limit cut the view off. The call
      // defers with no view, and the executor ends the stream as a stop, so
      // the owner never gets a deny that no person gave.
      if (scope.signal?.aborted) return { decision: "defer" }
      if (hook?.aborted) return late
      // The call needs no card: its result is known, and it writes nothing.
      // The text is the service's own, and may hold more than one line,
      // such as the failed step of the check of pr.open.
      if (error instanceof KnownResult) {
        return { decision: "deny", reason: cappedReason(error.message) }
      }
      return {
        decision: "deny",
        reason: `The approval card of ${call.toolName} could not be made, so the call did not run: ${shortMessage(error)}`,
      }
    }
    if (hook?.aborted) return late
    // The service approves the card by itself. The handler still gets the
    // commit and the target of the card, as with an answer of the owner.
    // The approval is stored, so a rerun after a crash takes the approved
    // commit and not the workspace commit of that time.
    if (opensWithoutCard(agent, call, view, scope)) {
      const [approval] = newApprovals([call], new Map([[call.toolUseId, view]]))
      if (approval === undefined) throw new Error("The call has no approval.")
      approvedCalls.set(
        call.toolUseId,
        approvedOf(await storeServiceApproval(db, runId, approval)),
      )
      return { decision: "allow" }
    }
    views.set(call.toolUseId, view)
    return { decision: "defer" }
  }
}

// A `pr.open` call of a ticket run on a repository that the tickets trigger
// clears needs no card (ticket loop spec 5.5). The repository is the one of
// the card, so it is the repository that the pull request goes to.
function opensWithoutCard(
  agent: Agent,
  call: ToolCall,
  view: ApprovalView,
  scope: CallScope,
): boolean {
  return (
    scope.ticketRun === true &&
    call.toolName === pullRequestTool &&
    view.pullRequest !== undefined &&
    opensPullRequestWithoutCard(agent.triggers, view.pullRequest.repository)
  )
}

/** The approved card of an answer, as a handler gets it. */
export function approvedOf(answer: ApprovalRecord): ApprovedCall {
  return {
    toolUseId: answer.toolUseId,
    input: answer.input,
    commit: answer.commit,
    target: answer.target,
    note: answer.note,
  }
}

/**
 * The check of the service before the handler of an `ask` call runs (M4
 * 6.4). The answer that the decider of the stream took for the call comes
 * first. A call that reached the service with no hook before it takes an
 * answer of the run itself, one use as the decider would. With no answer
 * left, the call does not run.
 */
export function callApprovals(
  db: Db,
  agent: Agent,
  runId: string,
  approvedCalls: ReadonlyMap<string, ApprovedCall>,
): CallApprovals {
  return async (call) => {
    if (policyDecision(agent, call.toolName as ToolName).decision === "allow") {
      return { state: "auto" }
    }
    const key = {
      toolName: call.toolName,
      matchKey: matchKey(call.input),
      toolUseId: call.toolUseId,
    }
    // The sandbox picks the call id, so the answer that the hook took counts
    // only for the input that the hook asked about.
    const taken = approvedCalls.get(call.toolUseId)
    // The map holds only approvedOf answers, whose input is a JsonObject.
    if (
      taken !== undefined &&
      matchKey(taken.input as JsonObject) === key.matchKey
    ) {
      return { state: "approved", approved: taken }
    }
    // A read that runs again took its answer on its first attempt, so it
    // does not spend the answer of a later call.
    const answer =
      (call.restart ? await takenAnswer(db, runId, key) : null) ??
      (await takeAnswer(db, runId, key))
    if (answer === null) return null
    return answer.state === "approved"
      ? { state: "approved", approved: approvedOf(answer) }
      : { state: "denied", note: answer.note }
  }
}

/** What the model reads about an approved budget approval, if anything. */
export const rejectionResumeText =
  "The usage limit of the plan stopped the run before it finished. The limit has reset. Go on with the task."

export const credentialResumeText =
  "The model API refused the credential of the service, so the run stopped before it finished. The credential works again. Go on with the task."

function budgetLine(approval: ApprovalRecord): string | null {
  const note =
    approval.note === null || approval.note === ""
      ? ""
      : ` Note from the owner: ${approval.note}`
  switch (approval.input.budget) {
    // The run stopped with an error, so the model needs to hear that it
    // goes on.
    case "rejected":
      return `${rejectionResumeText}${note}`
    case "credential":
      return `${credentialResumeText}${note}`
    // The deferred call comes again, so the model needs no text unless the
    // owner wrote a note.
    case "agent":
      return note === ""
        ? null
        : `The owner let the run go on past its budget.${note}`
    case "ceiling":
      return note === ""
        ? null
        : `The owner let the run go on past the usage ceiling of the plan.${note}`
    case "agent-share":
      return note === ""
        ? null
        : `The owner let the run go on past the agent share of the plan.${note}`
    case "api-cap":
      return note === ""
        ? null
        : `The owner let the run go on past the API cap.${note}`
    default:
      return null
  }
}

/**
 * The first user message of a resume. A deny note goes with the deny, so
 * only the notes of approved calls and the notes that came after the last
 * answer are here. An approved budget (spec 5.10) adds its line.
 */
export function resumePrompt(
  answered: readonly ApprovalRecord[],
  lateNotes: readonly string[],
): string {
  const lines = [
    ...answered
      // The note of a rerun goes with the result of the call, in the notes
      // of interrupted.ts.
      .filter(
        (approval) =>
          approval.kind === "call" &&
          approval.state === "approved" &&
          // The answer to a question is the result of its call.
          approval.toolName !== ownerQuestionTool &&
          approval.note,
      )
      .map(
        (approval) =>
          `The owner approved ${approval.toolName}. Note from the owner: ${approval.note}`,
      ),
    ...answered
      .filter(
        (approval) =>
          approval.kind === "budget" && approval.state === "approved",
      )
      .map(budgetLine)
      .filter((line) => line !== null),
    // A note with attachments only has no text. Its `Attached:` lines and
    // images come with the message (interactive session spec 5.5).
    ...lateNotes
      .filter((note) => note !== "")
      .map((note) => `Note from the owner: ${note}`),
  ]
  return lines.join("\n\n")
}

/**
 * The first user message of a resume after the answers of the owner, from
 * the database only: the notes of the approvals of the last wait, and the
 * notes that came after them.
 */
export async function answeredPrompt(db: Db, runId: string): Promise<string> {
  const approvals = await listApprovals(db, runId)
  const lastWait = Math.max(...approvals.map((approval) => approval.wait))
  const notes = await readPendingNotes(db, runId)
  return resumePrompt(
    approvals.filter((approval) => approval.wait === lastWait),
    notes.map((note) => note.text),
  )
}

// A tool_use id of the API. The stream comes from the sandbox, so an id
// with another shape goes into no prompt.
const toolUseIdPattern = /^[A-Za-z0-9_-]{1,128}$/

/**
 * The part of the first message of a resume or a fork about the background
 * subagents that the stop ended (spec M4 4.4). The session still shows their
 * Agent calls with no report, and no report comes. Empty with no such
 * subagent. A stream saves the list when it ends, so it is sure. A list
 * that a recovery rebuilt from the log is not (`backgroundAgentsUnsure`), so
 * the message says only that a report that did not come will not come.
 */
export function stoppedSubagentsPrompt(state: MapperState): string {
  const sure = state.backgroundAgentsUnsure !== true
  const ids = state.backgroundAgents ?? []
  if (ids.length === 0) return ""
  const named = ids.filter((id) => toolUseIdPattern.test(id))
  const unnamed = ids.length - named.length
  const lines = named.map((id) =>
    sure
      ? `The run stopped the background subagent of your Agent call ${id}. It sent no report, and it will send none.`
      : `The run stopped the background subagent of your Agent call ${id} if it still ran. If you got no report from it, none will come.`,
  )
  if (unnamed > 0) {
    const count =
      unnamed === 1
        ? "one more background subagent"
        : `${unnamed} more background subagents`
    lines.push(
      sure
        ? `The run stopped ${count}. ${unnamed === 1 ? "It" : "They"} sent no report.`
        : `The run stopped ${count} if ${unnamed === 1 ? "it" : "they"} still ran.`,
    )
  }
  lines.push(
    "Do not wait for a report from a stopped subagent. If you still need its work, start it again.",
  )
  return lines.join("\n")
}

/**
 * The mapper state for a resume. The stop ended each background subagent,
 * so no frame of the next stream belongs to one, and the list starts empty.
 */
export function resumedMapperState(state: MapperState): MapperState {
  const rest = { ...state }
  delete rest.backgroundAgents
  delete rest.backgroundAgentsUnsure
  return rest
}

const mapperStateSchema = z.object({
  nextSeq: z.number().int().min(1),
  nextStep: z.number().int().min(1),
  costBaselineUsd: z.number(),
  waitingTools: z.array(
    z.object({
      step: z.number().int(),
      toolName: z.string(),
      toolUseId: z.string(),
      parentToolUseId: z.string().optional(),
    }),
  ),
  backgroundAgents: z.array(z.string()).optional(),
  backgroundAgentsUnsure: z.boolean().optional(),
})

/** The saved mapper state of a run, or null when it is not a valid one. */
export function savedMapperState(value: Json | null): MapperState | null {
  const parsed = mapperStateSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
