// The parts of approvals (spec 5.7) that the executor needs: the match of a
// repeat call, the view of an approval, the decider of a stream, and the
// first message of a resume. The answer of the owner is in
// platform/controls/approvals.ts.

import { z } from "zod"

import type { Agent, ApprovalView } from "../define"
import {
  listApprovals,
  takeAnswer,
  type ApprovalRecord,
  type NewApproval,
} from "../db/approvals"
import { getToolCall } from "../db/ledger"
import type { Db } from "../db/pool"
import { readPendingNotes } from "../db/runs"
import type { Json, JsonObject } from "../runtime/events"
import type { MapperState } from "../runtime/map-events"
import { policyDecision } from "../runtime/policy"
import type { ToolCall, ToolDecider } from "../runtime/runner"

/** The input without the `reason` that the platform adds to `ask` tools. */
export function withoutReason(input: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries(input).filter(([key]) => key !== "reason")
  )
}

function reasonOf(input: JsonObject): string | null {
  return typeof input.reason === "string" ? input.reason : null
}

function canonical(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort()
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

function fieldValue(value: Json): string {
  return typeof value === "string" ? value : JSON.stringify(value)
}

/**
 * What the card shows. A tool with no approval view, or a view that fails,
 * gets a plain view: the tool name, its description, and one field for each
 * top-level input field.
 */
export function approvalView(agent: Agent, call: ToolCall): ApprovalView {
  const input = withoutReason(call.input)
  const tool = agent.tools.find((candidate) => candidate.name === call.toolName)
  const plain: ApprovalView = {
    question: `Allow ${call.toolName}?`,
    effect: tool?.description ?? "",
    fields: Object.entries(input).map(([label, value]) => ({
      label,
      value: fieldValue(value),
    })),
  }
  if (tool?.approval === undefined) return plain
  const parsed = tool.input.safeParse(input)
  if (!parsed.success) return plain
  try {
    // The view takes the parsed input of its own tool, as the handler does.
    const view = tool.approval(parsed.data as never)
    return {
      question: view.question,
      effect: view.effect,
      fields: view.fields.map((field) => ({ ...field })),
      body: view.body,
    }
  } catch {
    return plain
  }
}

/** The approvals that the deferred calls of one stream open. */
export function newApprovals(agent: Agent, calls: ToolCall[]): NewApproval[] {
  const byKey = new Map<string, NewApproval>()
  for (const call of calls) {
    const key = `${call.toolName}\n${matchKey(call.input)}`
    const view = approvalView(agent, call)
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
      calls: (known?.calls ?? 0) + 1,
    })
  }
  return [...byKey.values()]
}

/** The text that the model gets for a denied call. */
export function denyReason(note: string | null): string {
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
 */
export function approvalDecider(
  db: Db,
  agent: Agent,
  runId: string
): ToolDecider {
  return async (call) => {
    const policy = policyDecision(agent, call.toolName)
    if (policy.decision === "allow") return policy
    if ((await getToolCall(db, runId, call.toolUseId)) !== null) {
      return { decision: "allow" }
    }
    const answer = await takeAnswer(db, runId, {
      toolName: call.toolName,
      matchKey: matchKey(call.input),
      toolUseId: call.toolUseId,
    })
    if (answer === null) return { decision: "defer" }
    return answer.state === "approved"
      ? { decision: "allow" }
      : { decision: "deny", reason: denyReason(answer.note) }
  }
}

/** What the model reads about an approved budget approval, if anything. */
export const rejectionResumeText =
  "The usage limit of the plan stopped the run before it finished. The limit has reset. Go on with the task."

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
  lateNotes: readonly string[]
): string {
  const lines = [
    ...answered
      // The note of a rerun goes with the result of the call, in the notes
      // of interrupted.ts.
      .filter(
        (approval) =>
          approval.kind === "call" &&
          approval.state === "approved" &&
          approval.note
      )
      .map(
        (approval) =>
          `The owner approved ${approval.toolName}. Note from the owner: ${approval.note}`
      ),
    ...answered
      .filter(
        (approval) =>
          approval.kind === "budget" && approval.state === "approved"
      )
      .map(budgetLine)
      .filter((line) => line !== null),
    ...lateNotes.map((note) => `Note from the owner: ${note}`),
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
    notes.map((note) => note.text)
  )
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
    })
  ),
})

/** The saved mapper state of a run, or null when it is not a valid one. */
export function savedMapperState(value: Json | null): MapperState | null {
  const parsed = mapperStateSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}
