// The tool call ledger (spec 5.6). Both runners call each tool handler
// through `createToolCaller`, so each call has a start record before its
// handler runs and a result record after it. The ledger keys on the
// tool_use_id of the model call (risk U1), never on the input, so two equal
// calls of one turn are two calls, and a call id that comes again gets the
// recorded result and does not run again.
//
// This file imports no SDK: the fake runner must load without it.

import { z } from "zod"

import {
  beginToolCall,
  finishToolCall,
  restartReadCall,
  type NewToolCall,
  type ToolCallEnd,
  type ToolCallRecord,
} from "../db/ledger"
import {
  ToolError,
  type Agent,
  type AnyTool,
  type ApprovedCall,
  type ToolContext,
  type ToolSandbox,
  type ToolFindings,
  type ToolReminders,
  type ToolStore,
} from "../define"
import { BlockedAddressError } from "../tools/address-guard"
import { memoryStore } from "../tools/kv"
import { ownerAskName, ownerSkipText } from "../tools/owner"
import { toJsonObject } from "./policy"
import { toolFailureFacts, type ToolFailureFacts } from "./tool-failure"

import type { JsonObject } from "@jrnxf/agents/chat/protocol"

import type { BlockedAttempt } from "../blocked/detect"
import type { Db } from "../db/pool"

/** The store of the ledger. The service keeps it in Postgres. */
export type ToolLedger = {
  /**
   * Writes the start of a call. `begun` is false when the ledger has the
   * call id already, and then `call` is the row that it has.
   */
  begin(call: NewToolCall): Promise<{ begun: boolean; call: ToolCallRecord }>
  /** Starts the next attempt of a read with no result. Null when taken. */
  restartRead(
    runId: string,
    toolUseId: string,
    attempt: number,
  ): Promise<ToolCallRecord | null>
  /** Writes the result of an attempt. Null when the attempt is not open. */
  finish(
    runId: string,
    toolUseId: string,
    attempt: number,
    end: ToolCallEnd,
  ): Promise<ToolCallRecord | null>
}

export function createLedger(db: Db): ToolLedger {
  return {
    begin: (call) => beginToolCall(db, call),
    restartRead: (runId, toolUseId, attempt) =>
      restartReadCall(db, runId, toolUseId, attempt),
    finish: (runId, toolUseId, attempt, end) =>
      finishToolCall(db, runId, toolUseId, attempt, end),
  }
}

/**
 * A ledger in memory, for a runner that has no database: the tests of the
 * runners and the fake service. It keeps the rules of the Postgres one.
 */
function callKey(runId: string, toolUseId: string): string {
  return `${runId}\n${toolUseId}`
}

export function memoryLedger(): ToolLedger {
  const calls = new Map<string, ToolCallRecord>()
  return {
    async begin(call) {
      const known = calls.get(callKey(call.runId, call.toolUseId))
      if (known !== undefined) return { begun: false, call: { ...known } }
      const record: ToolCallRecord = {
        ...call,
        attempt: 1,
        state: "started",
        source: null,
        output: null,
        isError: false,
        error: null,
        note: null,
        startedAt: new Date(),
        endedAt: null,
      }
      calls.set(callKey(call.runId, call.toolUseId), record)
      return { begun: true, call: { ...record } }
    },
    async restartRead(runId, toolUseId, attempt) {
      const known = calls.get(callKey(runId, toolUseId))
      if (
        known === undefined ||
        known.attempt !== attempt ||
        known.effect !== "read" ||
        (known.state !== "started" && known.state !== "interrupted")
      ) {
        return null
      }
      Object.assign(known, {
        attempt: attempt + 1,
        state: "started",
        startedAt: new Date(),
        endedAt: null,
      })
      return { ...known }
    },
    async finish(runId, toolUseId, attempt, end) {
      const known = calls.get(callKey(runId, toolUseId))
      if (
        known === undefined ||
        known.attempt !== attempt ||
        known.state !== "started"
      ) {
        return null
      }
      Object.assign(known, { ...end, endedAt: new Date() })
      return { ...known }
    },
  }
}

const messageLimit = 300

/** The text that the model gets for a call that fails the run. */
export const failedText = "The tool call failed, and the run stops."

// The first line only, so no stack trace or long detail reaches the model or
// the record.
export function shortMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const line = raw.split("\n", 1)[0]?.trim() ?? ""
  const message = line === "" ? "The tool failed with no message." : line
  return message.length > messageLimit
    ? `${message.slice(0, messageLimit - 1)}…`
    : message
}

/** The text of a handler result for the model. */
export function outputText(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined) return "Done."
  return JSON.stringify(value)
}

/** What the model gets for one call. */
export type ToolResult = {
  text: string
  isError: boolean
  /** Set when the call fails the run. The runner stops the run with it. */
  failure: string | null
  /** The typed facts of that failure, when the handler threw. */
  failureFacts?: ToolFailureFacts
}

/**
 * The text of a call that the ledger has, for the model. A failed call of a
 * tool that returns no errors fails the run again, as the first attempt did.
 */
export function recordedText(
  call: ToolCallRecord,
  tool: AnyTool,
): ToolResult | null {
  switch (call.state) {
    case "done":
      return { text: call.output ?? "", isError: call.isError, failure: null }
    case "failed":
      return {
        text: call.output ?? "",
        isError: call.isError,
        failure: replayFailure(call, tool),
      }
    case "not_applied":
      return {
        text: "An earlier attempt of this call was interrupted and did not take effect. It did not run again. Call the tool again if it is still needed.",
        isError: true,
        failure: null,
      }
    case "abandoned":
      return {
        text: abandonedText(call.note),
        isError: true,
        failure: null,
      }
    case "asked":
      return {
        text: "An earlier attempt of this call was interrupted, and its result is not known. The owner decides if it runs again.",
        isError: true,
        failure: null,
      }
    case "started":
    case "interrupted":
      return null
  }
}

/** The failure that a recorded failed call gives, null for a tool that returns errors. */
export function replayFailure(
  call: ToolCallRecord,
  tool: AnyTool,
): string | null {
  if (call.state !== "failed" || tool.returnErrors) return null
  return call.error ?? failedText
}

export function abandonedText(note: string | null): string {
  const text =
    "An earlier attempt of this call was interrupted, and its result is not known. The owner chose not to run it again."
  return note === null ? text : `${text} Note from the owner: ${note}`
}

/** Runs a handler and turns its result or its throw into a ledger end. */
export async function runHandler(
  tool: AnyTool,
  input: unknown,
  context: ToolContext,
  onError?: (error: unknown) => void,
): Promise<ToolCallEnd> {
  // AnyTool takes `never` so that tools of every schema fit in one list. The
  // caller parses the input with `tool.input` first.
  const handler = tool.handler as (
    input: unknown,
    context: ToolContext,
  ) => unknown
  try {
    const value = await handler(input, context)
    return {
      state: "done",
      source: "handler",
      output: outputText(value),
      isError: false,
      error: null,
    }
  } catch (error) {
    onError?.(error)
    if (error instanceof ToolError) {
      return {
        state: "done",
        source: "handler",
        output: error.message,
        isError: true,
        error: null,
      }
    }
    const message = shortMessage(error)
    return {
      state: "failed",
      source: "handler",
      output: tool.returnErrors ? message : failedText,
      isError: true,
      error: message,
      facts: toolFailureFacts(error),
    }
  }
}

/** The result for the model of a handler end. */
export function endResult(tool: AnyTool, end: ToolCallEnd): ToolResult {
  const fails = end.state === "failed" && !tool.returnErrors
  return {
    text: end.output,
    isError: end.isError,
    failure: fails ? (end.error ?? failedText) : null,
    ...(fails && end.facts !== undefined ? { failureFacts: end.facts } : {}),
  }
}

export type ToolCallerInput = {
  /** Takes each call that the address guard refused (blocked attempts spec). */
  onBlocked?: (attempt: BlockedAttempt) => void
  ledger: ToolLedger
  run: { id: string; number?: number }
  agent: { id: string }
  /**
   * The store of the agent (spec 6). The executor passes the one in Postgres.
   * The default keeps the store of one stream in memory, for the tests of the
   * runners.
   */
  store?: ToolStore
  /** The reminders of the run (reminders spec 4.3). */
  reminders?: ToolReminders
  /** The findings of the run, for the findings tools (findings spec 5.7). */
  findings?: ToolFindings
  /**
   * The sandbox of the run, bound to it (M4 6.4). The executor passes it for
   * an agent with a workspace. A handler gets it as `context.sandbox`.
   */
  sandbox?: ToolSandbox
  /**
   * The answers of the owner, as the service keeps them (M4 6.4). With it,
   * each call of an `ask` tool runs only with an approved answer, also when
   * no hook asked about the call first. The executor always passes it. A
   * test of a tool alone can leave it out.
   */
  approvals?: CallApprovals
}

/**
 * The answer of the service for one call: `auto` for a tool that needs no
 * approval, the approved card, a denial, or null when the run has no answer
 * left for the call.
 */
export type CallAnswer =
  | { state: "auto" }
  | { state: "approved"; approved: ApprovedCall }
  | { state: "denied"; note: string | null }
  | null

export type CallApprovals = (call: {
  toolName: string
  toolUseId: string
  /** The input without `reason`. */
  input: JsonObject
  /** True for a read that runs again after a stop. Its answer is used. */
  restart: boolean
}) => Promise<CallAnswer>

/** The text of an `ask` call that has no approved answer. */
export function unapprovedText(toolName: string, answer: CallAnswer): string {
  if (answer?.state === "denied") {
    // A denied question is a question that the owner skipped.
    if (toolName === ownerAskName) return ownerSkipText(answer.note)
    const text = `The owner denied this call of ${toolName}, so it did not run.`
    return answer.note === null
      ? text
      : `${text} Note from the owner: ${answer.note}`
  }
  return `${toolName} needs the approval of the owner, and the service has no approved answer for this call, so it did not run and nothing was written.`
}

export type ToolCallInput = {
  tool: AnyTool
  toolUseId: string
  /** The input of the model without `reason`, as the ledger stores it. */
  input: JsonObject
  /** The input after `tool.input` parsed it, for the handler. */
  parsed: unknown
}

/**
 * The call of the model as the ledger takes it: `reason` off for an `ask`
 * tool (the platform added it, and the handler must not see it), then the
 * input parsed with the schema of the tool. Both runners use this one
 * function. `error` is the text of an input that does not fit, for the model.
 */
export function prepareCall(
  agent: Pick<Agent, "policy">,
  tool: AnyTool,
  toolUseId: string,
  args: unknown,
): { call: ToolCallInput } | { error: string } {
  const values: Record<string, unknown> =
    typeof args === "object" && args !== null && !Array.isArray(args)
      ? { ...args }
      : {}
  if (agent.policy[tool.name] === "ask") delete values.reason
  const parsed = tool.input.safeParse(values)
  if (!parsed.success) {
    return { error: shortMessage(z.prettifyError(parsed.error)) }
  }
  return {
    call: {
      tool,
      toolUseId,
      input: toJsonObject(values),
      parsed: parsed.data,
    },
  }
}

export type ToolCaller = (call: ToolCallInput) => Promise<ToolResult>

// The calls that run in this process, for all streams. A stream can end
// while a handler of an auto call still runs (the model called it with an
// ask tool, and the ask deferred). The resumed stream is a new caller, and
// its replay of that call id must join the run, not find a start with no
// result.
const running = new Map<string, Promise<ToolResult>>()

/**
 * Forgets the calls that run in this process. A test calls it to stand for
 * the death of the process: a handler that never ends then belongs to a
 * process that is gone, and the next stream does not join it.
 */
export function forgetRunningCalls(): void {
  running.clear()
}

function failed(message: string): ToolResult {
  return { text: failedText, isError: true, failure: message }
}

/**
 * The caller of the tools of one stream. A call id that is still running in
 * this process, in this stream or in an earlier one, joins that run. A call id that the ledger has from an earlier
 * stream gets its recorded result, except a read with no result, which runs
 * again. A write with a start and no result never runs here: recovery
 * (platform/runs/interrupted.ts) settles it first.
 */
export function createToolCaller(input: ToolCallerInput): ToolCaller {
  const { ledger, run, agent } = input
  const store = input.store ?? memoryStore()

  async function attempt(
    call: ToolCallInput,
    attemptNumber: number,
    restart = false,
  ): Promise<ToolResult> {
    let approvedCall: ApprovedCall | undefined
    // The check of the service, after the start record (M4 6.4 step 4).
    // The hook can be skipped by a process in the sandbox, so its allow
    // counts for nothing here.
    if (input.approvals !== undefined) {
      let answer: CallAnswer
      try {
        answer = await input.approvals({
          toolName: call.tool.name,
          toolUseId: call.toolUseId,
          input: call.input,
          restart,
        })
      } catch (error) {
        const end: ToolCallEnd = {
          state: "failed",
          source: "handler",
          output: failedText,
          isError: true,
          error: `The approval of ${call.tool.name} could not be read: ${shortMessage(error)}`,
        }
        return finishWith(call, attemptNumber, end)
      }
      if (answer?.state === "approved") approvedCall = answer.approved
      else if (answer?.state !== "auto") {
        return finishWith(call, attemptNumber, {
          state: "done",
          source: "handler",
          output: unapprovedText(call.tool.name, answer),
          isError: true,
          error: null,
        })
      }
    }
    const context: ToolContext = {
      run: { id: run.id, number: run.number },
      agent: { id: agent.id },
      toolCall: { id: call.toolUseId, attempt: attemptNumber },
      store,
      ...(input.reminders === undefined ? {} : { reminders: input.reminders }),
      ...(input.findings === undefined ? {} : { findings: input.findings }),
      ...(approvedCall === undefined ? {} : { approvedCall }),
      ...(input.sandbox === undefined ? {} : { sandbox: input.sandbox }),
    }
    const end = await runHandler(call.tool, call.parsed, context, (error) => {
      if (error instanceof BlockedAddressError) {
        input.onBlocked?.({
          kind: "network_refused",
          subject: error.host,
          detail: `${call.tool.name}: ${error.address} is a private address`,
          toolUseId: call.toolUseId,
        })
      }
    })
    return finishWith(call, attemptNumber, end)
  }

  async function finishWith(
    call: ToolCallInput,
    attemptNumber: number,
    end: ToolCallEnd,
  ): Promise<ToolResult> {
    let finished: ToolCallRecord | null
    try {
      finished = await ledger.finish(run.id, call.toolUseId, attemptNumber, end)
    } catch (error) {
      // The handler ran, but its result is not recorded. The call stays
      // open, so recovery treats its result as not known.
      return failed(
        `The result of ${call.tool.name} could not be recorded: ${shortMessage(error)}`,
      )
    }
    if (finished === null) {
      return failed(
        `The ledger did not take the result of ${call.tool.name}, as the call is not open any more.`,
      )
    }
    return endResult(call.tool, end)
  }

  async function callOnce(call: ToolCallInput): Promise<ToolResult> {
    let begun: { begun: boolean; call: ToolCallRecord }
    try {
      begun = await ledger.begin({
        runId: run.id,
        toolUseId: call.toolUseId,
        toolName: call.tool.name,
        effect: call.tool.effect,
        input: call.input,
      })
    } catch (error) {
      // No start record, so the handler must not run.
      return failed(
        `The start of ${call.tool.name} could not be recorded: ${shortMessage(error)}`,
      )
    }
    if (begun.begun) return attempt(call, begun.call.attempt)
    const known = begun.call
    const recorded = recordedText(known, call.tool)
    if (recorded !== null) return recorded
    if (known.effect === "read") {
      // A read has no side effect, so a read with no result runs again.
      let restarted: ToolCallRecord | null
      try {
        restarted = await ledger.restartRead(
          run.id,
          call.toolUseId,
          known.attempt,
        )
      } catch (error) {
        return failed(
          `The start of ${call.tool.name} could not be recorded: ${shortMessage(error)}`,
        )
      }
      if (restarted !== null) return attempt(call, restarted.attempt, true)
    }
    return failed(
      `The call ${call.toolUseId} of ${call.tool.name} has a start record and no result, so it does not run again.`,
    )
  }

  return (call) => {
    const key = `${run.id}\n${call.toolUseId}`
    const joined = running.get(key)
    if (joined !== undefined) return joined
    const result = callOnce(call).finally(() => {
      running.delete(key)
    })
    running.set(key, result)
    return result
  }
}
