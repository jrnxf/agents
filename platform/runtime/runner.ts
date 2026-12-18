// The boundary between the executor and the agent loop (spec 5.1, 5.2). The
// executor (T14) and the fake runner (T11) know only these types, so this
// file imports no SDK type. The SDK runner in sdk-runner.ts is the one that
// talks to the Agent SDK.

import type {
  AttachmentRef,
  JsonObject,
  ServiceLineEvent,
  PlatformEvent,
  ResultEvent,
} from "@jrnxf/agents/chat/protocol"
import type { UUID } from "node:crypto"

import type { BlockedAttempt } from "../blocked/detect"
import type {
  Agent,
  Effort,
  PromptContext,
  ToolName,
  ToolSandbox,
  ToolFindings,
  ToolReminders,
  ToolStore,
} from "../define"
import type { CallApprovals, ToolLedger } from "./ledger"
import type { MapperState } from "./map-events"
import type { HandoffSource, RunContainer } from "./sandboxed"
import type { ToolFailureFacts } from "./tool-failure"

/** One call of an agent tool, as the policy hook sees it. */
export type ToolCall = {
  toolName: ToolName
  toolUseId: string
  input: JsonObject
}

export type ToolDecision =
  | { decision: "allow" }
  | { decision: "defer" }
  | { decision: "deny"; reason: string }

/**
 * Decides one call of an agent tool. The default is the policy of the agent:
 * auto allows, ask defers. A resume (T26) passes the decisions of the owner.
 * The runner itself allows StructuredOutput and denies every tool that the
 * agent does not define, so a decider sees only agent tools.
 */
export type ToolDecider = (
  call: ToolCall,
  options?: DecideOptions,
) => ToolDecision | Promise<ToolDecision>

export type DecideOptions = {
  /**
   * Aborts when the hook that asks is past its time: `claude` denied the
   * call already, so the decider must not defer it.
   */
  signal?: AbortSignal
}

/**
 * An image of the owner, as a base64 block of the Messages API (interactive
 * session spec 5.5). The block goes before the text block of its message.
 */
export type ImageBlock = {
  type: "image"
  source: {
    type: "base64"
    media_type: "image/png" | "image/jpeg" | "image/gif" | "image/webp"
    data: string
  }
}

/**
 * What a message of the owner sends besides its text: its images, and one
 * `Attached:` line for each file that the service wrote into the sandbox.
 */
export type MessageAttachments = { images: ImageBlock[]; lines: string[] }

/**
 * A held steer of an earlier stream, as the log keeps it (spec 5.3). `lines`
 * are the `Attached:` lines of its files in the sandbox. `images` are the
 * image blocks of a steer with no text and no files: its push again sends
 * them (5.5).
 */
export type HeldSteer = { text: string; lines: string[]; images: ImageBlock[] }

/** A steer with its attachments. The service claimed them under `id`. */
export type SteerMessage = MessageAttachments & {
  id: UUID
  refs: AttachmentRef[]
}

/**
 * The run of a stream. `model` and `effort` are the stored ones of the run
 * (interactive session spec 5.6). With no model, the stream takes the model
 * of the agent. With no effort, it sends none.
 */
export type StreamRun = {
  id: string
  number?: number
  model?: string
  effort?: Effort | null
  /** The run whose suggestion started this one, for the prompt (M4 6.16). */
  handoffFrom?: HandoffSource | null
  /**
   * The note block of a wake (reminders spec 4.5). The first message holds
   * it after the prompt of the agent. A resume sends none.
   */
  reminderNote?: string | null
}

export type StartRunInput = {
  agent: Agent
  run: StreamRun
  context: PromptContext
  decide?: ToolDecider
  /**
   * Takes each call that the policy hook denied or the address guard
   * refused (blocked attempts spec).
   */
  onBlocked?: (attempt: BlockedAttempt) => void
  /** The answers of the owner, for the check of an `ask` call (M4 6.4). */
  approvals?: CallApprovals
  /**
   * The ledger of the tool calls (spec 5.6). The executor passes the one in
   * Postgres. The default keeps the ledger of one stream in memory, for the
   * tests of the runners.
   */
  ledger?: ToolLedger
  /** The store of the agent (spec 6). The default is a store in memory. */
  store?: ToolStore
  /** The reminders of the run, for remind (reminders spec 4.3). */
  reminders?: ToolReminders
  /** The findings of the run, for the findings tools (findings spec 5.7). */
  findings?: ToolFindings
  /**
   * The sandbox of the run, bound to it (M4 6.4). The executor passes it for
   * an agent with a workspace, and the tools get it as `context.sandbox`.
   */
  sandbox?: ToolSandbox
  /**
   * The container in which `claude` runs, for an agent of design B (M4 6.3).
   * With it, the child runs there with its built-in tools.
   */
  container?: RunContainer
  /**
   * The attachments of the first user message of the stream: of the first
   * message of the run, or of the notes that a resume carries.
   */
  attachments?: MessageAttachments
  /**
   * True for a run that a person started, or a follow-up or a retry of one
   * (interactive session 5.1). Its system prompt says that a person reads it.
   */
  interactive?: boolean
  /**
   * The lowest seq of the stream: one past the last event in the log of the
   * run. The service writes events before a stream, as the `sandbox` event
   * at the open (interactive session 5.7), and the stream must not reuse
   * their seq. The default is 1.
   */
  firstSeq?: number
}

/** A new stream of a run after a defer, from the state that the last one saved. */
export type ResumeRunInput = StartRunInput & {
  sessionId: string
  /** The mapperState of the outcome before, so steps and seq go on. */
  mapperState: MapperState
  /** The first user message of the stream. The default is "". */
  prompt?: string
  /** Start a new session from the old one, for a retry (T27). */
  forkSession?: boolean
}

export type RunFailure =
  /** The run could not start, for example with no credential. */
  | { kind: "start"; message: string }
  /** The tools of system:init differ from the definition (spec 5.11). */
  | { kind: "init_tools"; message: string; missing: string[]; extra: string[] }
  /** A tool handler failed, and the tool does not return its errors. */
  | {
      kind: "tool"
      message: string
      toolName: string
      toolUseId: string | null
      /** The layer and the status of the service that failed, when known. */
      facts?: ToolFailureFacts
    }
  /** The last result is an error, for example error_max_turns. */
  | {
      kind: "result"
      message: string
      subtype: string
      /**
       * The terminal reason of an error result of subtype "success", such
       * as prompt_too_long. Absent for another result.
       */
      terminalReason?: string | null
      /** The api_error_status of that result, as for model_api. */
      status?: number | null
    }
  /**
   * The model API answered with an error, for example a 401 for a revoked
   * plan token, a 402 from the spend cap of the model proxy, a 429 for the
   * plan limit or a 529. `claude` 2.1.332 ends such a run with a result of
   * subtype "success", is_error true and terminal reason api_error. The
   * message is the text of that result.
   */
  | {
      kind: "model_api"
      message: string
      /**
       * The api_error_status of the result. Null for a stream from the
       * sandbox, as code there can forge it: the record of the model proxy
       * gives the status of such a run.
       */
      status?: number | null
    }
  /**
   * The child failed or ended with no result. The detail holds the full
   * error and the facts of the start, null when the child threw nothing.
   */
  | {
      kind: "process"
      message: string
      detail?: string | null
      /**
       * The exit code of `claude` in the sandbox, as Podman gave it: 137
       * after a SIGKILL. Null or none when the child did not exit, or ran
       * on the host.
       */
      exitCode?: number | null
    }

/** A steer that got an id and never entered the context of the model. */
export type UndeliveredSteer = {
  id: string
  text: string
  attachments?: AttachmentRef[]
}

/**
 * The answer of removeSteer. "removed": the CLI dropped it from its queue,
 * also for a second call. "read": the model has it. "dropped": the stream
 * ended first, and the steer is in undeliveredSteers. "not_found": no steer
 * of this stream has the id.
 */
export type SteerRemoval = "removed" | "read" | "dropped" | "not_found"

/**
 * The answer of sendNow (interactive session spec 5.3). "sending": the
 * runner interrupts the turn in flight, or pushes a held steer again.
 * "in_flight": another Send now waits for its interrupt result. "not_live":
 * the stream takes no more input. The rest as for SteerRemoval.
 */
export type SendNowAnswer =
  | "sending"
  | "read"
  | "removed"
  | "dropped"
  | "in_flight"
  | "not_live"
  | "not_found"

type OutcomeBase = {
  /** The session of the stream, null when the child never reported one. */
  sessionId: string | null
  /** Saved with the run, for the resume after a defer. */
  mapperState: MapperState
  /**
   * The steers that steer() accepted and that the model never read, for
   * example because the last result came first. Each has a steer event and
   * no steer.read, so the caller must end or resend them. Empty for a run
   * with no such steer.
   */
  undeliveredSteers: UndeliveredSteer[]
}

export type RunOutcome = OutcomeBase &
  (
    | { status: "finished"; result: ResultEvent }
    | { status: "failed"; failure: RunFailure; result: ResultEvent | null }
    | {
        status: "deferred"
        result: ResultEvent
        /**
         * Every call that the decider deferred in this stream, in order. The
         * result names only the last one, and the owner must answer all.
         */
        deferred: ToolCall[]
      }
    | { status: "interrupted"; result: ResultEvent | null }
  )

export type RunHandle = {
  /**
   * The events of the stream, in order. One consumer reads them. The run
   * does not wait for the consumer, so the outcome comes even when nobody
   * reads the events.
   */
  events: AsyncIterable<PlatformEvent>
  /** Resolves when the child has ended. It never rejects. */
  outcome: Promise<RunOutcome>
  /**
   * Gives the run a new user message for its next model call. Throws
   * RunNotLiveError when the run takes no more input. The steer event comes
   * at once, and steer.read comes when the model gets the message, before
   * the step.start of that call. A steer that the model never reads is in
   * the undeliveredSteers of the outcome. A steer with attachments has the
   * id under which the service claimed them.
   */
  steer(text: string, message?: SteerMessage): { id: string }
  /**
   * Takes a steer back before the model reads it. A removed steer gets a
   * steer.remove event.
   */
  removeSteer(id: string): Promise<SteerRemoval>
  /**
   * Stops the turn in flight and runs the queued steers next, in the same
   * session, as a turn of their own (interactive session spec 5.3). It is
   * not a stop: the run goes on. A held steer is pushed again with no
   * interrupt. `held` is a held steer of an earlier stream of the run, from
   * the log: the stream does not know it, and pushes its text again. A
   * runner with no turns of its own, as a test double, may leave it out,
   * and the executor then answers not_live.
   */
  sendNow?(id: string, held?: HeldSteer): Promise<SendNowAnswer>
  /**
   * Stops the run. The outcome is interrupted. With `now`, the stop for a
   * deploy: the child dies at once, with no SDK interrupt, so the CLI writes
   * no end of the turn into the transcript and recovery (T31) resumes the
   * session as a crash left it. A runner with no child treats it as a
   * plain interrupt.
   */
  interrupt(options?: { now?: boolean }): Promise<void>
  /**
   * Puts a line of the service into the stream, with the next seq, so it
   * sits in the transcript where it happened: a line of the model proxy
   * (M4 6.11), as a refused request, the spend of the run or a sample of a
   * plan window. A stream that has ended drops it. A runner with no mapper
   * of its own, as a test double, may leave it out.
   */
  serviceLine?(body: ServiceLineEvent): void
}

/** What a runner saw of one stream, for its outcome. */
export type StreamEnd = {
  sessionId: string | null
  mapperState: MapperState
  undeliveredSteers: UndeliveredSteer[]
  /** The first failure of the run, which is its reason. */
  failure: RunFailure | null
  interrupted: boolean
  /** The last mapped result of the stream. */
  lastResult: ResultEvent | null
  deferred: ToolCall[]
  /** The first line of what the stream threw, null when it ended. */
  thrown: string | null
  /** All of what the stream threw, with the start facts. Null with thrown. */
  thrownDetail?: string | null
  /** The exit code of `claude` in the sandbox, for a failed process. */
  childExitCode?: number | null
}

/**
 * The outcome of a stream. Both runners use it, so a fake run ends the way
 * a real one does.
 */
export function streamOutcome(end: StreamEnd): RunOutcome {
  const base = {
    sessionId: end.sessionId,
    mapperState: end.mapperState,
    undeliveredSteers: end.undeliveredSteers,
  }
  const { failure, lastResult } = end
  if (failure !== null) {
    return { ...base, status: "failed", failure, result: lastResult }
  }
  if (end.interrupted) {
    return { ...base, status: "interrupted", result: lastResult }
  }
  // The iterator throws after an error result. The result is the reason.
  if (lastResult === null) {
    const message =
      end.thrown === null
        ? "The child ended with no result."
        : `The child failed: ${end.thrown}`
    return {
      ...base,
      status: "failed",
      failure: {
        kind: "process",
        message,
        detail: end.thrownDetail ?? null,
        exitCode: end.childExitCode ?? null,
      },
      result: null,
    }
  }
  if (lastResult.status === "deferred") {
    return {
      ...base,
      status: "deferred",
      result: lastResult,
      deferred: end.deferred,
    }
  }
  // A result of subtype "success" that is an error is no schema failure.
  // With terminal reason api_error, the model API answered with an error,
  // and the text of the result is the cause. Another reason, such as
  // prompt_too_long, fails again on the same input, so it stays a result
  // failure, with the text of the result as its message.
  const errorText =
    lastResult.status === "error" && lastResult.subtype === "success"
      ? (lastResult.text ?? "")
      : ""
  if (
    lastResult.status === "error" &&
    lastResult.subtype === "success" &&
    lastResult.terminalReason === "api_error"
  ) {
    return {
      ...base,
      status: "failed",
      failure: {
        kind: "model_api",
        message: errorText || "The model API returned an error.",
        status: lastResult.apiErrorStatus ?? null,
      },
      result: lastResult,
    }
  }
  if (lastResult.status === "error") {
    const errors = lastResult.errors.join("; ")
    return {
      ...base,
      status: "failed",
      failure: {
        kind: "result",
        subtype: lastResult.subtype,
        message:
          errorText !== ""
            ? `The run ended with an error: ${errorText}`
            : `The run ended with ${lastResult.subtype}${errors ? `: ${errors}` : "."}`,
        ...(lastResult.subtype === "success"
          ? {
              terminalReason: lastResult.terminalReason,
              status: lastResult.apiErrorStatus ?? null,
            }
          : {}),
      },
      result: lastResult,
    }
  }
  return { ...base, status: "finished", result: lastResult }
}

export type Runner = {
  start(input: StartRunInput): RunHandle
  resume(input: ResumeRunInput): RunHandle
}

export class RunNotLiveError extends Error {
  constructor(runId: string) {
    super(`The run ${runId} takes no more input.`)
    this.name = "RunNotLiveError"
  }
}

export type EventChannel<T> = {
  push(value: T): void
  close(): void
  iterable: AsyncIterable<T>
}

/**
 * An unbounded queue with one reader. A runner pushes while the reader can
 * lag behind, and the reader gets every value, also after close.
 */
export function createEventChannel<T>(): EventChannel<T> {
  const values: T[] = []
  let closed = false
  let wake: (() => void) | null = null
  const notify = () => {
    wake?.()
    wake = null
  }
  async function* read(): AsyncGenerator<T> {
    for (;;) {
      const value = values.shift()
      if (value !== undefined) {
        yield value
        continue
      }
      if (closed) return
      await new Promise<void>((resolve) => (wake = resolve))
    }
  }
  return {
    push(value) {
      if (closed) return
      values.push(value)
      notify()
    },
    close() {
      closed = true
      notify()
    },
    iterable: { [Symbol.asyncIterator]: read },
  }
}
