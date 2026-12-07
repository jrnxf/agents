// The run state machine (spec 5.3). It is pure: no database, no clock. The
// data access in platform/db/runs.ts calls it inside a transaction, so the
// only moves that reach the table are the ones below.

import { z } from "zod"

import { maxManualInputLength } from "../triggers/manual"
import { safeResultUrl } from "./result-url"

import type { AgentResult, ResultHandoff, ResultLevel } from "../define"
import type { FailureCause } from "./failure-cause"

export const runStates = [
  "queued",
  "running",
  "waiting",
  "succeeded",
  "failed",
  "cancelled",
] as const

export type RunState = (typeof runStates)[number]

// The moves of spec 5.3, with the callers that spec 5.7 and 5.8 name:
// - queued -> running: a slot is free and the budget allows it.
// - queued -> cancelled: the owner cancels before the run starts.
// - running -> waiting: an `ask` call deferred, and the process ended.
// - running -> succeeded | failed | cancelled: the end of the stream.
// - waiting -> running: the owner answered every approval, and the run resumes.
// - waiting -> cancelled: a cancel needs no process.
// A resume after a crash keeps the state `running`: it is no move.
// A retry is a new run, so a final run never moves again.
export const allowedMoves: Readonly<Record<RunState, readonly RunState[]>> = {
  queued: ["running", "cancelled"],
  running: ["waiting", "succeeded", "failed", "cancelled"],
  waiting: ["running", "cancelled"],
  succeeded: [],
  failed: [],
  cancelled: [],
}

export function isTerminalState(state: RunState): boolean {
  return allowedMoves[state].length === 0
}

export function isRunState(value: unknown): value is RunState {
  return runStates.some((state) => state === value)
}

export function canMove(from: RunState, to: RunState): boolean {
  return allowedMoves[from].includes(to)
}

/**
 * The failure of a run. `step` is the failed step, or null for a run that
 * failed before its first step (for example with no credential).
 */
export type RunFailureRecord = {
  message: string
  step: number | null
  /** Where the failure came from. The UI picks the retry it offers by it. */
  kind?: FailureKind
  /**
   * The error of the SDK when the message is the last text of the model, as
   * for a run with no valid result. Null otherwise.
   */
  detail?: string | null
  /** The typed cause (docs/specs/run-failure.md). */
  cause?: FailureCause
}

/**
 * The kinds of RunFailure in the runtime, and `platform` for a failure of the
 * executor itself, such as a resume that could not start.
 */
export const failureKinds = [
  "start",
  "init_tools",
  "tool",
  "result",
  "model_api",
  "process",
  "platform",
] as const
export type FailureKind = (typeof failureKinds)[number]

export type MoveDetail = { failure?: RunFailureRecord }

export type Transition = { state: RunState; failure: RunFailureRecord | null }

export class InvalidRunMoveError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "InvalidRunMoveError"
  }
}

/**
 * Checks one move and returns the new state. Throws InvalidRunMoveError for
 * a move that spec 5.3 does not allow, and for a move to `failed` that does
 * not name the failed step.
 */
export function transition(
  from: RunState,
  to: RunState,
  detail: MoveDetail = {},
): Transition {
  if (!canMove(from, to)) {
    const reason = isTerminalState(from)
      ? `The run is ${from}, which is a final state.`
      : `A ${from} run moves to ${allowedMoves[from].join(" or ")}.`
    throw new InvalidRunMoveError(
      `A run cannot move from ${from} to ${to}. ${reason}`,
    )
  }
  if (to !== "failed") {
    if (detail.failure !== undefined) {
      throw new InvalidRunMoveError(
        `Only a failed run has a failure, not a run that moves to ${to}.`,
      )
    }
    return { state: to, failure: null }
  }
  const { failure } = detail
  if (failure === undefined) {
    throw new InvalidRunMoveError(
      "A failed run must name its failed step and give a message.",
    )
  }
  if (failure.message.trim() === "") {
    throw new InvalidRunMoveError("The failure of a run needs a message.")
  }
  if (
    failure.step !== null &&
    !(Number.isInteger(failure.step) && failure.step >= 1)
  ) {
    throw new InvalidRunMoveError(
      `The failed step must be a whole number from 1, or null. Got ${failure.step}.`,
    )
  }
  return { state: to, failure }
}

const defaultResultSchema: z.ZodType<AgentResult> = z.object({
  sentence: z.string().trim().min(1),
  label: z.string().trim().min(1).optional(),
  level: z.enum(["ok", "warn", "alert"]).optional(),
  notify: z.boolean().optional(),
  url: z.string().optional(),
  handoff: z
    .object({ task: z.string(), repository: z.string().optional() })
    .optional(),
})

export type DerivedResult = {
  sentence: string | null
  label: string | null
  /** What the agent found. Null when it gave no level. */
  level: ResultLevel | null
  /** The result asks for a notification (M2 spec 5.5). Not stored. */
  notify: boolean
  /**
   * The link of the result, such as a pull request (M4 7). Only a valid
   * structured result has one, and only a safe https URL. The run stores it,
   * and the ticket loop reads it at the end of a ticket run (ticket loop spec
   * 5.3).
   */
  url: string | null
  /**
   * What the run gives to the start form of another agent (M4 6.14).
   * Only a valid structured result has one, with a task that is not empty.
   */
  handoff: StoredHandoff | null
  /** Where the sentence came from. The UI can mark a run with no structured output. */
  source: "structured" | "text" | "failure" | "none"
}

const sentenceLimit = 200

export type StoredHandoff = { task: string; repository: string | null }

const repositoryPattern = /^[\w.-]+\/[\w.-]+$/

/**
 * The hand-off of a result, as the run stores it. The task is cut to the
 * longest manual input, so the start form can send it as it is. A repository
 * that is not "owner/name" is dropped, so it never matches a workspace.
 */
function storedHandoff(
  handoff: ResultHandoff | undefined,
): StoredHandoff | null {
  if (handoff === undefined) return null
  // The manual start counts UTF-16 units, so the cut does too, and it never
  // splits a surrogate pair.
  let task = ""
  for (const point of handoff.task.trim()) {
    if (task.length + point.length > maxManualInputLength) break
    task += point
  }
  task = task.trim()
  if (task === "") return null
  const repository = handoff.repository?.trim() ?? ""
  return {
    task,
    repository: repositoryPattern.test(repository) ? repository : null,
  }
}

// The limit counts code points, so a cut never splits a surrogate pair.
function clipSentence(text: string): string {
  const points = Array.from(text)
  return points.length > sentenceLimit
    ? `${points.slice(0, sentenceLimit - 3).join("")}...`
    : text
}

function firstLine(text: string | null): string | null {
  if (text === null) return null
  const line = text
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part !== "")
  return line === undefined ? null : clipSentence(line)
}

/**
 * The result sentence and the label of a run (spec 5.3). The agent
 * gives them as structured output. Spec 5.3 does not say what a run shows
 * without them, so this is the rule: the failure message of a failed run,
 * else the first line of the final text, else nothing. A run that shows a
 * fallback has no label, and it
 * never asks for a notification. The sentence of the agent and of the text
 * is cut to 200 characters, as a notification can carry it.
 */
export function deriveResult(input: {
  structuredOutput: unknown
  text: string | null
  failureMessage?: string | null
  /** The `result` schema of the agent. The default checks only the shape. */
  schema?: z.ZodType<AgentResult>
}): DerivedResult {
  if (input.structuredOutput !== null && input.structuredOutput !== undefined) {
    const parsed = (input.schema ?? defaultResultSchema).safeParse(
      input.structuredOutput,
    )
    if (parsed.success) {
      return {
        sentence: clipSentence(parsed.data.sentence.trim()),
        label: parsed.data.label?.trim() || null,
        level: parsed.data.level ?? null,
        notify: parsed.data.notify === true,
        url: safeResultUrl(parsed.data.url),
        handoff: storedHandoff(parsed.data.handoff),
        source: "structured",
      }
    }
  }
  const failure = input.failureMessage?.trim()
  const fallback = {
    label: null,
    level: null,
    notify: false,
    url: null,
    handoff: null,
  }
  if (failure) return { ...fallback, sentence: failure, source: "failure" }
  const line = firstLine(input.text)
  if (line !== null) return { ...fallback, sentence: line, source: "text" }
  return { ...fallback, sentence: null, source: "none" }
}
