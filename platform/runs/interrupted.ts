// The calls that a crash interrupted (spec 5.6). Recovery (T31) settles the
// open calls of a run before it goes on, the executor runs the reruns that
// the owner approved, and the first message of the resume tells the model
// the recorded result of each interrupted call.
//
// For an agent with a workspace, the executor settles the calls after the
// sandbox of the run starts again, so each reconcile reads the record of its
// call there (M4 6.5).

import {
  ReconcileError,
  type Agent,
  type AnyTool,
  type ApprovalView,
  type ToolContext,
  type ToolSandbox,
} from "../define"
import type { NewApproval } from "../db/approvals"
import {
  abandonToolCall,
  askToRerun,
  claimRerun,
  finishToolCall,
  getToolCall,
  listAskedToolCalls,
  listOpenToolCalls,
  listToolCalls,
  settleToolCall,
  type ToolCallRecord,
} from "../db/ledger"
import type { Db } from "../db/pool"
import { readEventLog, type RunRecord } from "../db/runs"
import { createAgentStore } from "../db/store"
import {
  abandonedText,
  endResult,
  failedText,
  outputText,
  replayFailure,
  runHandler,
  shortMessage,
} from "../runtime/ledger"
import type { StoredEvent } from "../runtime/events"
import { approvalView } from "./approvals"

function toolOf(agent: Agent, call: ToolCallRecord): AnyTool | undefined {
  return agent.tools.find((tool) => tool.name === call.toolName)
}

/** What a reconcile or a rerun of a call of a run needs beyond the store. */
export type CallScope = {
  /** The sandbox of the run, for an agent with a workspace. */
  sandbox?: ToolSandbox
  /** Aborts when the service stops for a deploy. */
  signal?: AbortSignal
}

function contextOf(
  db: Db,
  agent: Agent,
  call: ToolCallRecord,
  scope: CallScope,
  runNumber?: number
): ToolContext {
  return {
    run: { id: call.runId, number: runNumber },
    agent: { id: agent.id },
    toolCall: { id: call.toolUseId },
    store: createAgentStore(db, agent.id),
    ...(scope.sandbox === undefined ? {} : { sandbox: scope.sandbox }),
    ...(scope.signal === undefined ? {} : { signal: scope.signal }),
  }
}

// The rerun card: the view of the tool, with the question and the effect of
// a rerun first.
function rerunApproval(
  agent: Agent,
  call: ToolCallRecord
): Omit<NewApproval, "kind"> {
  const tool = toolOf(agent, call)
  const view: ApprovalView =
    tool === undefined
      ? {
          question: "",
          effect: "",
          fields: Object.entries(call.input).map(([label, value]) => ({
            label,
            value: typeof value === "string" ? value : JSON.stringify(value),
          })),
        }
      : approvalView(agent, {
          toolName: tool.name,
          toolUseId: call.toolUseId,
          input: call.input,
        })
  return {
    toolName: call.toolName,
    toolUseId: call.toolUseId,
    input: call.input,
    // One rerun row for each call id, which no repeat call can match.
    matchKey: `rerun:${call.toolUseId}`,
    reason: null,
    question: `Run ${call.toolName} again? ${view.question}`.trim(),
    effect:
      `The service stopped during this call, so its result is not known. Approve runs it one more time. Deny does not run it. ${view.effect}`.trim(),
    fields: [...view.fields],
    body: view.body ?? null,
    calls: 1,
  }
}

// Asks the reconcile of the tool. The result is null when the call did not
// take effect, "unknown" when the reconcile cannot tell, `failed` when it
// could not check for a failure that also fails the handler, and "stopped"
// when the service stops for a deploy during the check.
async function reconciled(
  db: Db,
  agent: Agent,
  tool: AnyTool,
  call: ToolCallRecord,
  scope: CallScope
): Promise<
  { output: string } | { failed: string } | null | "unknown" | "stopped"
> {
  if (tool.reconcile === undefined) return "unknown"
  const parsed = tool.input.safeParse(call.input)
  if (!parsed.success) return "unknown"
  // The reconcile takes the parsed input of its own tool, as the handler
  // does.
  const reconcile = tool.reconcile as (
    context: ToolContext & { input: unknown }
  ) => unknown
  try {
    const value = await reconcile({
      ...contextOf(db, agent, call, scope),
      input: parsed.data,
    })
    return value === null ? null : { output: outputText(value) }
  } catch (error) {
    if (scope.signal?.aborted) return "stopped"
    if (error instanceof ReconcileError) return { failed: shortMessage(error) }
    return "unknown"
  }
}

export type SettleResult =
  /** Every open call has a known end, and the run can go on. */
  | { next: "resume" }
  /**
   * The owner must answer if a write call runs again. The run is in
   * `waiting`, and `events` are the approvals for the live views.
   */
  | { next: "waiting"; run: RunRecord; events: StoredEvent[] }
  /**
   * The service stops for a deploy. The calls that no check settled stay
   * open, and the next start checks them again.
   */
  | { next: "stopped" }

/**
 * Settles each call of a run with a start and no result, for a run that a
 * crash stopped (T31 calls it before the resume). A read becomes
 * `interrupted`, and the model can call it again. A write runs its
 * reconcile. A write with no reconcile, or a reconcile that cannot tell,
 * opens a rerun approval, and the run moves to `waiting`. A reconcile that
 * could not check fails its call, as the handler would have failed. No
 * write handler runs here.
 */
export async function settleInterruptedCalls(
  db: Db,
  agent: Agent,
  runId: string,
  scope: CallScope = {}
): Promise<SettleResult> {
  const toAsk: Omit<NewApproval, "kind">[] = []
  for (const call of await listOpenToolCalls(db, runId)) {
    if (scope.signal?.aborted) return { next: "stopped" }
    const tool = toolOf(agent, call)
    if (call.effect === "read") {
      await settleToolCall(db, runId, call.toolUseId, { state: "interrupted" })
      continue
    }
    const found =
      tool === undefined
        ? "unknown"
        : await reconciled(db, agent, tool, call, scope)
    if (found === "stopped") return { next: "stopped" }
    if (found === "unknown") {
      toAsk.push(rerunApproval(agent, call))
    } else if (found === null) {
      await settleToolCall(db, runId, call.toolUseId, { state: "not_applied" })
    } else if ("failed" in found) {
      await settleToolCall(db, runId, call.toolUseId, {
        state: "failed",
        source: "reconcile",
        output: tool?.returnErrors ? found.failed : failedText,
        isError: true,
        error: found.failed,
      })
    } else {
      await settleToolCall(db, runId, call.toolUseId, {
        state: "done",
        source: "reconcile",
        output: found.output,
        isError: false,
        error: null,
      })
    }
  }
  if (toAsk.length === 0) return { next: "resume" }
  const asked = await askToRerun(db, runId, toAsk)
  return { next: "waiting", ...asked }
}

/**
 * Runs the reruns that the owner approved, one time each, and ends the
 * calls that the owner chose not to run again. The executor calls it before
 * the resume, so the model gets the results. `failure` is set when a rerun
 * threw and its tool does not return errors: then the run fails.
 */
export async function runReruns(
  db: Db,
  agent: Agent,
  run: { id: string; number?: number },
  /**
   * True when the service stops for a deploy. No rerun starts then: the call
   * stays `asked` with its approval, and the next start runs it.
   */
  stopped: () => boolean = () => false,
  scope: CallScope = {}
): Promise<{ failure: string | null }> {
  const runId = run.id
  for (const asked of await listAskedToolCalls(db, runId)) {
    if (stopped()) break
    const call = await claimRerun(db, runId, asked.toolUseId)
    if (call === null) {
      await abandonToolCall(db, runId, asked.toolUseId)
      continue
    }
    const tool = toolOf(agent, call)
    const parsed = tool?.input.safeParse(call.input)
    if (tool === undefined || parsed === undefined || !parsed.success) {
      const message = `The tool ${call.toolName} cannot run again: the agent has no such tool, or the input does not fit it.`
      await finishToolCall(db, runId, call.toolUseId, call.attempt, {
        state: "failed",
        source: "handler",
        output: failedText,
        isError: true,
        error: message,
      })
      return { failure: message }
    }
    const end = await runHandler(
      tool,
      parsed.data,
      contextOf(db, agent, call, scope, run.number)
    )
    const finished = await finishToolCall(
      db,
      runId,
      call.toolUseId,
      call.attempt,
      end
    )
    if (finished === null) {
      return {
        failure: `The ledger did not take the rerun result of ${call.toolName}.`,
      }
    }
    const result = endResult(tool, end)
    if (result.failure !== null) return { failure: result.failure }
  }
  return { failure: null }
}

function noteOf(call: ToolCallRecord): string | null {
  const head = `The call ${call.toolName} (${call.toolUseId}) was interrupted.`
  switch (call.state) {
    case "done":
      if (call.source === "reconcile") {
        return `${head} The tool checked. Its result: ${call.output}`
      }
      if (call.effect === "write" && call.attempt > 1) {
        return `${head} The owner approved one more run of it. Its result: ${call.output}`
      }
      return `${head} Its recorded result: ${call.output}`
    case "failed":
      return `${head} Its recorded result is an error: ${call.error ?? call.output}`
    case "interrupted":
      return `${head} It is a read with no result, so you can call it again.`
    case "not_applied":
      return `${head} It did not take effect. Call the tool again if it is still needed.`
    case "abandoned":
      return `${call.toolName} (${call.toolUseId}): ${abandonedText(call.note)}`
    case "started":
    case "asked":
      return null
  }
}

// The calls of the ledger that the event log never showed as a step: the
// service died after the ledger wrote the start and before the step.start
// event was stored. They come from the last stream, so they started after
// its run.start. A later stream began after them, and its model has their
// notes already.
async function unloggedCallIds(db: Db, runId: string): Promise<string[]> {
  const log = await readEventLog(db, runId)
  const logged = new Set<string>()
  let lastStart: Date | null = null
  for (const { event, at } of log) {
    if (event.type === "run.start") lastStart = at
    if (event.type === "step.start" && event.kind === "tool") {
      logged.add(event.toolUseId)
    }
  }
  return (await listToolCalls(db, runId))
    .filter(
      (call) =>
        !logged.has(call.toolUseId) &&
        (lastStart === null || call.startedAt >= lastStart)
    )
    .map((call) => call.toolUseId)
}

/**
 * The lines of the first message of a resume about the interrupted calls:
 * the recorded result of each call of `toolUseIds` that the ledger has, and
 * of each call that the ledger has and the log has no step for. The ids are
 * the tool steps that the stream left open. An id with no ledger row is a
 * deferred call, and the approval covers it.
 *
 * `failure` is set when a recorded call failed in a tool that returns no
 * errors. The first attempt did not report its failure before the process
 * died, so the run fails now, as it would have then.
 */
export async function interruptedCallNotes(
  db: Db,
  agent: Agent,
  runId: string,
  toolUseIds: readonly string[]
): Promise<{ text: string; failure: string | null }> {
  const ids = new Set([...toolUseIds, ...(await unloggedCallIds(db, runId))])
  const lines: string[] = []
  let failure: string | null = null
  for (const toolUseId of ids) {
    const call = await getToolCall(db, runId, toolUseId)
    if (call === null) continue
    const note = noteOf(call)
    if (note !== null) lines.push(note)
    const tool = toolOf(agent, call)
    if (failure === null && tool !== undefined) {
      failure = replayFailure(call, tool)
    }
  }
  return { text: lines.join("\n\n"), failure }
}
