// The browser side of the two SSE streams (spec 5.4).
//
// The reducers are pure: frames in, state out. They need no browser, so the
// tests run them with `bun test`. The hooks at the end wire EventSource to
// them and hold no logic of their own.

// This file has no import of its own, so the browser bundle gets no server
// code with it.
import { fromSdkName } from "@platform/define/names"
import { useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import { keys } from "./keys"
import { refresh } from "./refresh"
import { workspaceChanged } from "./run-changed"

import type {
  ApiClock,
  ApiJson,
  ApiLiveFrame,
  ApiLiveRun,
  ApiLogged,
  ApiOutputFormat,
  ApiRunDelta,
  ApiRunEnd,
  ApiRunState,
  ApiStep,
  ApiStepStart,
  ApiTokens,
  ApiToolInput,
  ApiToolOutput,
  ApprovalPullRequest,
  ApprovalState,
  AttachmentRef,
  ChangeSummary,
  StoredEvent,
} from "@platform/http/api-types"

/* ------------------------------------------------------------------
   The run stream: state
------------------------------------------------------------------ */

export type ApiJsonObject = { [key: string]: ApiJson }

/** One step of the transcript, in the order the run started it. */
export type StreamStep = {
  step: number
  kind: ApiStep["kind"]
  status: ApiStep["status"]
  /** Set on a tool step. */
  toolName: string | null
  toolUseId: string | null
  /**
   * The tool use id of the Agent call whose subagent made this step (M4 8,
   * E6). Null for a step of the main loop.
   */
  parentToolUseId: string | null
  /** The text of a text or thinking step. It grows with the deltas. */
  text: string
  /** The input of a tool call. Null until `tool.input` arrives. */
  input: ApiJsonObject | null
  /** The text of the tool result. Null until the tool returns. */
  output: string | null
  /**
   * How the UI shows the result of a tool call (M4 8, E1): the format of its
   * tool, never its name. Null for a text or thinking step, and for a call
   * whose step.start frame gave none.
   */
  format: ApiOutputFormat | null
  /**
   * The output that the tool sent while the call runs (M4 8, E2): at most
   * its last `LIVE_OUTPUT_CHARS` characters. Null before the first chunk, and
   * after the result, which holds the output.
   */
  liveOutput: string | null
  /** True once the live output went over the cap: its start is gone. */
  liveCut: boolean
  /** The time limit of the call in seconds. Null when its tool states none. */
  limitSec: number | null
  isError: boolean
  /**
   * The start of the step, for the duration of a step that runs now. Each
   * time of a step is the time that the log took its event, on the clock of
   * the service (see `RunView.clockOffsetMs`). Null when the frame had no
   * time. A resume after a wait moves it.
   */
  startedAt: number | null
  /**
   * The first step of the model call that holds this step: one model turn.
   * Null for an event from before the service named it.
   */
  turn: number | null
  /** When the step began. A resume does not move it. */
  openedAt: number | null
  /** When the input of a tool call was complete, so the tool could start. */
  inputAt: number | null
  /**
   * When the call can start to run: `inputAt`, or a resume after it. The
   * model writes the input after the step starts, and an approval holds the
   * call, so the time bar of a command counts from here. Null while an
   * approval holds the call.
   */
  callStartedAt: number | null
  /** When the tool returned. */
  resultAt: number | null
  /** When the usage of the step came: about the end of its model call. */
  usageAt: number | null
  durationMs: number | null
  tokens: ApiTokens | null
  /** An estimate (spec risk R8). */
  costUsd: number | null
  /** Set when the call waited for the owner. */
  approval: StepApproval | null
  /**
   * True for a step that a retry from the failed step copied from the
   * failed run (spec 5.8). The model did not do it again.
   */
  reused: boolean
}

/** The approval of a tool call, as the card shows it. */
export type StepApproval = {
  /** Null until the service stores the approval. */
  id: string | null
  toolName: string
  toolUseId: string
  /** The input without `reason`, once the approval is stored. */
  input: ApiJsonObject
  state: ApprovalState
  question: string | null
  effect: string | null
  fields: { label: string; value: string }[]
  body: string | null
  /** Why the model makes the call. */
  reason: string | null
  /** The note that went to the model with the answer. */
  note: string | null
  /** The calls of the wait that this one answer covers. */
  calls: number
  /** The pull request that the call opens, for a card with a review. */
  pullRequest: ApprovalPullRequest | null
  /** The size of the change that the review shows. Its files load lazily. */
  changes: ChangeSummary | null
}

/** The result of the last query of the run. */
export type RunResult = {
  status: "success" | "error" | "deferred"
  subtype: string
  text: string | null
  errors: string[]
  /** Null for a run in the sandbox: its cost comes from the model proxy. */
  totalCostUsd: number | null
  usage: ApiTokens
}

/** A message that the owner sent into the live run. */
export type RunSteer = {
  id: string
  text: string
  /**
   * The newest step when the message came, and then the newest step when
   * the model read it. Null before the first step.
   */
  afterStep: number | null
  /**
   * `queued` until the model reads it (`read`). The owner can take back a
   * queued steer (`removed`). `dropped`: the run gave its last answer first.
   * `held`: a Send now cut the turn that the message started, during a tool
   * call, so the runner did not send it again. The owner can send it again.
   */
  status: "queued" | "read" | "removed" | "dropped" | "held"
  /**
   * What the Send now of this message stopped: a reply in flight, a tool
   * call or a turn of earlier messages. Unset for a message that the owner
   * did not send now, or before the interrupt result came.
   */
  cut?: "text" | "tool" | "steer"
  /** The files that the message sent, in order. Unset for none. */
  attachments?: AttachmentRef[]
}

/**
 * A model request of the sandbox that the model proxy refused (M4 6.11). It
 * shows after the newest step when it came.
 */
export type RunRefusal = {
  reason: "endpoint" | "model" | "feature" | "cap" | "busy"
  message: string
  afterStep: number | null
}

/** A start of the sandbox at another network level than the one before it. */
export type RunNetworkChange = {
  from: "none" | "limited" | "full"
  to: "none" | "limited" | "full"
  afterStep: number | null
}

/** A message for a waiting run. It goes with the coming answer of the owner. */
export type RunNote = {
  id: string
  text: string
  /** The files that the note sent, in order. Unset for none. */
  attachments?: AttachmentRef[]
}

/** Everything the run view needs, built from the frames of one stream. */
export type RunView = {
  /** The highest stored seq applied. A reconnect resumes after it. */
  lastSeq: number
  /** Null until the first event says more than the record does. */
  state: ApiRunState | null
  model: string | null
  /** The steps in the order they started. */
  steps: StreamStep[]
  /** The step that gets the deltas now: started and not ended. */
  openStep: number | null
  result: RunResult | null
  /** The running total of the session. An estimate. */
  totalCostUsd: number
  /** The messages that the owner steered in, in order. */
  steers: RunSteer[]
  /** The model requests that the proxy refused, in order. */
  refusals: RunRefusal[]
  /** The starts of the sandbox at another network level, in order. */
  networkChanges: RunNetworkChange[]
  /** The notes for the coming answer, in order. A result takes them. */
  notes: RunNote[]
  /** The step the owner cancelled the run at. Null for none, or no step yet. */
  cancelledAtStep: number | null
  /**
   * The state of the container from the last `sandbox` event (interactive
   * session 5.7). Null before the first one. After the end of the run,
   * `ApiRun.workspace` gives the state.
   */
  container: "starting" | "running" | "stopped" | null
  /** True after the `end` frame. The stream is closed and stays closed. */
  ended: boolean
  /** When the first query began, on the clock of the service. */
  startedAt: number | null
  /**
   * When the run stopped work: the final result of a query, or the end of
   * the last background subagent after it. Null while the run goes on, so a
   * clock runs while a background subagent works after the result.
   */
  endedAt: number | null
  /**
   * The background subagents that run now, from the `background.agents`
   * events. A run from before the event has none, so its clock stops at the
   * result as before.
   */
  backgroundAgents: number
  /** True from a final result to the next step of the main loop. */
  resultEnded: boolean
  /**
   * The waits for the owner: from a deferred result to the resume. `to` is
   * null while the run waits.
   */
  waits: { from: number; to: number | null }[]
  /**
   * The clock of the service less the clock of the browser, from the clock
   * frame of the newest connection. A clock that runs now counts to
   * `Date.now() + clockOffsetMs`. A time between two events needs none: both
   * are times of the service. 0 before the first clock frame.
   */
  clockOffsetMs: number
}

/**
 * The last step of the main loop. A steer, note or refusal sits after it, as
 * the steps of a subagent show only under their Agent call.
 */
function lastMainStep(view: RunView): number | null {
  return view.steps.findLast((s) => s.parentToolUseId === null)?.step ?? null
}

export function initialRunView(): RunView {
  return {
    lastSeq: 0,
    state: null,
    model: null,
    steps: [],
    openStep: null,
    result: null,
    totalCostUsd: 0,
    steers: [],
    refusals: [],
    networkChanges: [],
    notes: [],
    cancelledAtStep: null,
    container: null,
    ended: false,
    startedAt: null,
    endedAt: null,
    backgroundAgents: 0,
    resultEnded: false,
    waits: [],
    clockOffsetMs: 0,
  }
}

/* ------------------------------------------------------------------
   The run stream: frames
------------------------------------------------------------------ */

/**
 * A stored event as the stream sends it. The service adds the output format
 * to the step.start frame of a tool call, the time limit to a tool.input
 * frame, and the time that the log took it to each.
 */
type StoredFrame = (StoredEvent | ApiStepStart | ApiToolInput) &
  Partial<ApiLogged>

export type RunStreamData =
  | StoredFrame
  | ApiRunDelta
  | ApiToolOutput
  | ApiRunEnd
  | ApiClock

/**
 * One SSE frame of the run stream. `id` is the `id:` line: set for a stored
 * event (it is the seq) and never for a delta or `end`.
 */
export type RunStreamFrame = {
  event: string
  id?: number
  data: RunStreamData
  /** The browser clock when the frame came, in milliseconds. Only the clock frame uses it. */
  at?: number
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseObject(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw)
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

const unstoredTypes = new Set([
  "clock",
  "text.delta",
  "thinking.delta",
  "tool.output",
  "end",
])

/** Reads the `data:` line of a run frame. Null when it is not a frame. */
// The id comes from the event and not from `lastEventId` of EventSource,
// which repeats the last id on every frame: a delta must not move the resume
// point.
export function parseRunFrame(
  event: string,
  raw: string,
): RunStreamFrame | null {
  const data = parseObject(raw)
  if (data === null || typeof data.type !== "string") return null
  if (unstoredTypes.has(data.type)) {
    // The server wrote the frame. Only its type name is checked here.
    return { event, data: data as RunStreamData }
  }
  if (typeof data.seq !== "number") return null
  return { event, id: data.seq, data: data as RunStreamData }
}

/** The URL of the run stream. A manual reconnect passes the last seq. */
export function runStreamUrl(runId: string, lastSeq: number): string {
  const base = `/api/runs/${encodeURIComponent(runId)}/events`
  return lastSeq > 0 ? `${base}?lastEventId=${lastSeq}` : base
}

/* ------------------------------------------------------------------
   The run stream: reducer
------------------------------------------------------------------ */

function newStep(
  step: number,
  kind: StreamStep["kind"],
  toolName: string | null,
  toolUseId: string | null,
  startedAt: number | null,
  reused = false,
  turn: number | null = null,
): StreamStep {
  return {
    step,
    kind,
    status: "running",
    toolName,
    toolUseId,
    parentToolUseId: null,
    text: "",
    input: null,
    output: null,
    format: null,
    liveOutput: null,
    liveCut: false,
    limitSec: null,
    isError: false,
    startedAt,
    turn,
    openedAt: startedAt,
    inputAt: null,
    callStartedAt: null,
    resultAt: null,
    usageAt: null,
    durationMs: null,
    tokens: null,
    costUsd: null,
    approval: null,
    reused,
  }
}

// The stored events carry the SDK name of a tool (`mcp__server__tool`). The UI
// shows the name of the agent definition (spec 12). A name that is not an SDK
// name, as of a tool of the SDK itself, stays as it is.
function definitionToolName(sdkName: string): string {
  try {
    return fromSdkName(sdkName)
  } catch {
    return sdkName
  }
}

// The step of an event: by number, or by tool use id when the number is null.
function indexOfStep(
  steps: StreamStep[],
  step: number | null,
  toolUseId?: string,
): number {
  if (step !== null) {
    const byNumber = steps.findIndex((s) => s.step === step)
    if (byNumber !== -1) return byNumber
  }
  return toolUseId === undefined
    ? -1
    : steps.findIndex((s) => s.toolUseId === toolUseId)
}

function patchStep(
  view: RunView,
  index: number,
  patch: Partial<StreamStep>,
): RunView {
  const current = view.steps[index]
  if (current === undefined) return view
  const steps = view.steps.slice()
  steps[index] = { ...current, ...patch }
  return { ...view, steps }
}

/** The files of a message, as a field to spread. None gives no field. */
function filesOf(attachments: AttachmentRef[] | undefined): {
  attachments?: AttachmentRef[]
} {
  return attachments !== undefined && attachments.length > 0
    ? { attachments }
    : {}
}

function patchSteer(
  view: RunView,
  id: string,
  patch: Partial<RunSteer>,
): RunView {
  return {
    ...view,
    steers: view.steers.map((s) => (s.id === id ? { ...s, ...patch } : s)),
  }
}

function applyStored(
  view: RunView,
  event: StoredFrame,
  at: number | null,
): RunView {
  switch (event.type) {
    case "run.start": {
      // step.end counts a step that waited for the owner from the resume, so
      // the clock of a step that is still open starts again here. A call
      // with its input runs from the resume too, also one that an approval
      // held.
      const steps = event.resumed
        ? view.steps.map((s) =>
            s.status === "running"
              ? {
                  ...s,
                  startedAt: at,
                  callStartedAt: s.inputAt === null ? null : at,
                }
              : s,
          )
        : view.steps
      const open = view.waits.at(-1)
      const waits =
        event.resumed && open !== undefined && open.to === null && at !== null
          ? [...view.waits.slice(0, -1), { ...open, to: at }]
          : view.waits
      return {
        ...view,
        steps,
        waits,
        state: "running",
        model: event.model,
        startedAt: view.startedAt ?? at,
        // A new `claude` has no subagent of the last one. A stream that the
        // end of the service cut gave no count of 0.
        backgroundAgents: 0,
      }
    }
    case "step.start": {
      if (indexOfStep(view.steps, event.step) !== -1) return view
      const step = {
        ...newStep(
          event.step,
          event.kind,
          event.toolName === undefined
            ? null
            : definitionToolName(event.toolName),
          event.toolUseId ?? null,
          at,
          event.reused === true,
          event.turn ?? null,
        ),
        format: ("output" in event ? event.output : undefined) ?? null,
        parentToolUseId: event.parentToolUseId ?? null,
      }
      const main = step.parentToolUseId === null
      return {
        ...view,
        steps: [...view.steps, step],
        // The deltas are of the main loop: a step of a subagent gets none.
        openStep: main ? event.step : view.openStep,
        // A new turn of the main loop, as the answer to the end of a
        // background subagent, works again after a result.
        ...(main && view.resultEnded && !step.reused
          ? { endedAt: null, resultEnded: false }
          : {}),
      }
    }
    case "step.end": {
      const index = indexOfStep(view.steps, event.step)
      const patched = patchStep(view, index, {
        status: event.status,
        durationMs: event.durationMs,
        // The stored text is the whole text. It replaces what the deltas built.
        ...(event.text === undefined ? {} : { text: event.text }),
      })
      return {
        ...patched,
        openStep: view.openStep === event.step ? null : view.openStep,
      }
    }
    case "tool.input": {
      const index = indexOfStep(view.steps, event.step, event.toolUseId)
      const toolName = definitionToolName(event.toolName)
      const limitSec =
        ("limitSec" in event ? event.limitSec : undefined) ?? null
      if (index === -1) {
        const step = {
          ...newStep(event.step, "tool", toolName, event.toolUseId, at),
          input: event.input,
          inputAt: at,
          limitSec,
          callStartedAt: at,
        }
        return { ...view, steps: [...view.steps, step] }
      }
      return patchStep(view, index, {
        input: event.input,
        inputAt: at,
        toolName,
        toolUseId: event.toolUseId,
        limitSec,
        callStartedAt: at,
      })
    }
    case "tool.result":
      return patchStep(
        view,
        indexOfStep(view.steps, event.step, event.toolUseId),
        // The result holds the output, so the live copy goes.
        {
          output: event.output,
          isError: event.isError,
          liveOutput: null,
          resultAt: at,
        },
      )
    case "approval.request": {
      const index = indexOfStep(view.steps, event.step, event.toolUseId)
      // The stored approval can come first after a reload. Keep it.
      if (view.steps[index]?.approval?.id) return { ...view, state: "waiting" }
      // The approval holds the call, so its time bar waits for the resume.
      const patched = patchStep(view, index, {
        callStartedAt: null,
        approval: {
          id: null,
          toolName: definitionToolName(event.toolName),
          toolUseId: event.toolUseId,
          input: event.input,
          state: "pending",
          question: null,
          effect: null,
          fields: [],
          body: null,
          reason: null,
          note: null,
          calls: 1,
          pullRequest: null,
          changes: null,
        },
      })
      return { ...patched, state: "waiting" }
    }
    case "approval": {
      const index = indexOfStep(view.steps, event.step, event.toolUseId)
      const patched = patchStep(view, index, {
        callStartedAt: null,
        approval: {
          id: event.id,
          toolName: event.toolName,
          toolUseId: event.toolUseId,
          input: event.input,
          state: event.state,
          question: event.question,
          effect: event.effect,
          fields: event.fields,
          body: event.body,
          reason: event.reason,
          note: null,
          calls: event.calls,
          pullRequest: event.pullRequest ?? null,
          changes: event.changes ?? null,
        },
      })
      return { ...patched, state: "waiting" }
    }
    case "approval.update": {
      const index = view.steps.findIndex((s) => s.approval?.id === event.id)
      const current = view.steps[index]?.approval
      const patched =
        current == null
          ? view
          : patchStep(view, index, {
              approval: { ...current, state: event.state, note: event.note },
            })
      // An answer takes the notes that came before it, as the server does.
      return event.state === "approved" || event.state === "denied"
        ? { ...patched, notes: [] }
        : patched
    }
    case "step.usage": {
      const tokens: ApiTokens = {
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cacheReadTokens: event.cacheReadTokens,
        cacheCreationTokens: event.cacheCreationTokens,
        thinkingTokens: event.thinkingTokens,
      }
      return patchStep(view, indexOfStep(view.steps, event.step), {
        tokens,
        usageAt: at,
      })
    }
    case "cost": {
      let next: RunView = { ...view, totalCostUsd: event.totalCostUsd }
      for (const part of event.steps) {
        next = patchStep(next, indexOfStep(next.steps, part.step), {
          costUsd: part.costUsd,
        })
      }
      return next
    }
    case "result":
      return {
        ...view,
        result: {
          status: event.status,
          subtype: event.subtype,
          text: event.text,
          errors: event.errors,
          totalCostUsd: event.totalCostUsd,
          usage: event.usage,
        },
        totalCostUsd: event.totalCostUsd ?? view.totalCostUsd,
        state: event.status === "deferred" ? "waiting" : view.state,
        ...(at === null
          ? {}
          : event.status === "deferred"
            ? { waits: [...view.waits, { from: at, to: null }] }
            : {
                // A background subagent that still runs works on.
                endedAt: view.backgroundAgents > 0 ? null : at,
                resultEnded: true,
              }),
        // The notes before a result went with an earlier answer. The server
        // reads the pending notes in the same way.
        notes: [],
      }
    case "background.agents": {
      const count = Math.max(0, event.count)
      // The last subagent ended after the result, and no new turn started.
      const ends =
        count === 0 && view.resultEnded && view.endedAt === null && at !== null
      return {
        ...view,
        backgroundAgents: count,
        ...(ends ? { endedAt: at } : {}),
      }
    }
    case "steer": {
      const steer: RunSteer = {
        id: event.id,
        text: event.text,
        afterStep: lastMainStep(view),
        status: "queued",
        ...filesOf(event.attachments),
      }
      return { ...view, steers: [...view.steers, steer] }
    }
    case "steer.read":
      // The model reads the message at its next call, so the message sits
      // after the steps that came before that call.
      return patchSteer(view, event.id, {
        status: "read",
        afterStep: lastMainStep(view),
      })
    case "steer.remove":
      return patchSteer(view, event.id, { status: "removed" })
    case "steer.drop":
      return patchSteer(view, event.id, { status: "dropped" })
    case "steer.now": {
      // The interrupt result ended a turn, not the run. The queued
      // messages run next.
      let next: RunView = {
        ...patchSteer(view, event.id, { cut: event.cut }),
        result: null,
        endedAt: null,
        resultEnded: false,
      }
      for (const id of event.resent) {
        next = patchSteer(next, id, { status: "queued" })
      }
      for (const id of event.held) {
        next = patchSteer(next, id, { status: "held" })
      }
      return next
    }
    case "note":
      // After a defer, a steer that the model never read becomes a note
      // with the same id.
      return {
        ...view,
        steers: view.steers.filter((s) => s.id !== event.id),
        notes: [
          ...view.notes,
          { id: event.id, text: event.text, ...filesOf(event.attachments) },
        ],
      }
    case "model.refusal": {
      const refusal: RunRefusal = {
        reason: event.reason,
        message: event.message,
        afterStep: lastMainStep(view),
      }
      return { ...view, refusals: [...view.refusals, refusal] }
    }
    case "model.spend":
      // The cost of a run in the sandbox, from the records of its model
      // proxy and the replies that are still open.
      return { ...view, totalCostUsd: event.usd }
    case "run.cancel":
      return { ...view, state: "cancelled", cancelledAtStep: event.step }
    case "sandbox":
      return { ...view, container: event.state }
    case "sandbox.network": {
      const change: RunNetworkChange = {
        from: event.from,
        to: event.to,
        afterStep: lastMainStep(view),
      }
      return { ...view, networkChanges: [...view.networkChanges, change] }
    }
    case "rate_limit.sample":
    case "mirror_error":
      // Not part of the transcript. Only the seq moves.
      return view
  }
}

function applyDelta(view: RunView, delta: ApiRunDelta): RunView {
  const index = indexOfStep(view.steps, delta.step)
  const step = view.steps[index]
  if (step === undefined) return view
  // A delta of a block that ended is late. The step.end event holds its text.
  if (step.status !== "running") return view
  const kind = delta.type === "text.delta" ? "text" : "thinking"
  if (step.kind !== kind) return view
  const text = delta.snapshot ? delta.text : step.text + delta.text
  return { ...patchStep(view, index, { text }), openStep: delta.step }
}

/**
 * The most characters of live output that a step keeps. It is the cap of the
 * service for the output of one call, so a long command cannot fill the
 * memory of the page.
 */
export const LIVE_OUTPUT_CHARS = 30_000

function applyToolOutput(view: RunView, frame: ApiToolOutput): RunView {
  const index = indexOfStep(view.steps, frame.step, frame.toolUseId)
  const step = view.steps[index]
  if (step === undefined || step.kind !== "tool") return view
  // Output of a call that ended is late. The result of the call holds it.
  if (step.status !== "running" || step.output !== null) return view
  // A snapshot is the output so far, for a client that connects during the
  // call. It replaces what the step has. So does a delta after a skip of the
  // service: the output between the two is gone.
  const replaces = frame.snapshot === true || frame.cut === true
  const text = replaces ? frame.text : (step.liveOutput ?? "") + frame.text
  const cut =
    frame.cut === true ||
    (!replaces && step.liveCut) ||
    text.length > LIVE_OUTPUT_CHARS
  return patchStep(view, index, {
    liveOutput: text.slice(-LIVE_OUTPUT_CHARS),
    liveCut: cut,
  })
}

// A delta has no seq. The type check narrows by literal, which a union of two
// literals in one member does not do, so a guard states it.
function isDelta(data: StoredFrame | ApiRunDelta): data is ApiRunDelta {
  return data.type === "text.delta" || data.type === "thinking.delta"
}

/**
 * Applies one frame. A stored event with a seq at or below `lastSeq` is a
 * repeat from a reconnect, so it changes nothing and the same object returns.
 */
export function reduceRunView(view: RunView, frame: RunStreamFrame): RunView {
  const { data } = frame
  if (data.type === "clock") {
    // One offset for the connection. Each frame that came later has its own
    // delay, so an offset per frame would move each clock a little.
    return frame.at === undefined
      ? view
      : { ...view, clockOffsetMs: data.now - frame.at }
  }
  if (data.type === "end") {
    // An ended run has no live step. The service stops each open step at the
    // end, but the log of a run that ended before that rule has none.
    const steps = view.steps.some((s) => s.status === "running")
      ? view.steps.map((s) =>
          s.status === "running" ? { ...s, status: "stopped" as const } : s,
        )
      : view.steps
    return { ...view, steps, state: data.state, ended: true, openStep: null }
  }
  if (data.type === "tool.output") return applyToolOutput(view, data)
  if (isDelta(data)) return applyDelta(view, data)
  if (data.seq <= view.lastSeq) return view
  // When the event happened, on the clock of the service. The time the frame
  // came is not used: it differs on each load by the delay of the network.
  return {
    ...applyStored(view, data, data.loggedAt ?? null),
    lastSeq: data.seq,
  }
}

/* ------------------------------------------------------------------
   The live runs stream
------------------------------------------------------------------ */

export const initialLiveRuns: ApiLiveRun[] = []

const endedStates = new Set<ApiRunState>(["succeeded", "failed", "cancelled"])

/** The live runs, oldest first. A new snapshot replaces the whole list. */
export function reduceLiveRuns(
  runs: ApiLiveRun[],
  frame: ApiLiveFrame,
): ApiLiveRun[] {
  switch (frame.type) {
    case "snapshot":
      return frame.runs
    case "run": {
      const known = runs.some((r) => r.id === frame.run.id)
      if (endedStates.has(frame.run.state)) {
        return known ? runs.filter((r) => r.id !== frame.run.id) : runs
      }
      return known
        ? runs.map((r) => (r.id === frame.run.id ? frame.run : r))
        : [...runs, frame.run]
    }
    case "step": {
      if (!runs.some((r) => r.id === frame.runId)) return runs
      return runs.map((r) =>
        r.id === frame.runId ? { ...r, step: frame.step } : r,
      )
    }
    case "tickets":
      // No run changed. The hook refreshes the tickets.
      return runs
    case "workspace":
      // An ended run, so it is not in the list. The hook reads it again.
      return runs
  }
}

// Each frame type of `/api/events`. EventSource hands the hook only the
// frames whose name it listens to, so a type left out here is dropped with
// no error. The `satisfies` fails the typecheck when one is missing.
const liveFrames = {
  snapshot: true,
  run: true,
  step: true,
  tickets: true,
  workspace: true,
} as const satisfies Record<ApiLiveFrame["type"], true>

const liveEventNames = Object.keys(liveFrames) as ApiLiveFrame["type"][]

const liveFrameTypes = new Set<string>(liveEventNames)

export function parseLiveFrame(
  event: string,
  raw: string,
): ApiLiveFrame | null {
  const data = parseObject(raw)
  if (data === null || data.type !== event || !liveFrameTypes.has(event)) {
    return null
  }
  // The server wrote the frame. Only its name was checked above.
  return data as ApiLiveFrame
}

/* ------------------------------------------------------------------
   Hooks
------------------------------------------------------------------ */

const runEventNames = [
  "clock",
  "run.start",
  "step.start",
  "step.end",
  "tool.input",
  "tool.result",
  "approval.request",
  "approval",
  "approval.update",
  "step.usage",
  "cost",
  "rate_limit.sample",
  "result",
  "background.agents",
  "mirror_error",
  "steer",
  "steer.read",
  "steer.remove",
  "steer.drop",
  "steer.now",
  "note",
  "model.refusal",
  "model.spend",
  "run.cancel",
  "sandbox",
  "sandbox.network",
  "text.delta",
  "thinking.delta",
  "tool.output",
  "end",
] as const

/** `not_found`: the service answered a 4xx that a new try will not change. */
export type Connection = "connecting" | "open" | "closed" | "not_found"

const firstRetryMs = 1_000
const maxRetryMs = 15_000

/**
 * True for each snapshot after the first of one stream: the stream was down,
 * and a run may have ended in the gap that no `run` frame reports.
 */
export function snapshotWatch(): (frame: ApiLiveFrame) => boolean {
  let seen = false
  return (frame) => {
    if (frame.type !== "snapshot") return false
    const again = seen
    seen = true
    return again
  }
}

/** The URL that the manual reconnect asks first, to read the status. */
export function runProbeUrl(runId: string): string {
  return `/api/runs/${encodeURIComponent(runId)}`
}

/**
 * EventSource hides the status of a failed connection. The probe reads it.
 * A 4xx (a missing run, a bad id) will not change on a new try. 408 and 429
 * do, and so does a 5xx or a probe that got no answer.
 */
export function reconnectAction(status: number | null): "retry" | "stop" {
  if (status === null) return "retry"
  if (status === 408 || status === 429) return "retry"
  return status >= 400 && status < 500 ? "stop" : "retry"
}

async function probeStatus(url: string): Promise<number | null> {
  try {
    const response = await fetch(url, { cache: "no-store" })
    return response.status
  } catch {
    return null
  }
}

// EventSource reconnects on its own after a dropped connection, and sends
// Last-Event-ID. It gives up after a bad status (CLOSED). Then this opens a
// new one by hand, and passes the last seq as a query parameter.
function openStream(options: {
  url: () => string
  names: readonly string[]
  /** A URL to ask for the status before a manual reconnect. */
  probe?: () => string
  onFrame: (name: string, event: MessageEvent<string>) => "continue" | "stop"
  onConnection: (connection: Connection) => void
}): () => void {
  let source: EventSource | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let delay = firstRetryMs

  // The next try waits twice as long as the last, up to maxRetryMs.
  function scheduleConnect(): void {
    timer = setTimeout(connect, delay)
    delay = Math.min(delay * 2, maxRetryMs)
  }

  function connect(): void {
    const current = new EventSource(options.url())
    source = current
    current.addEventListener("open", () => {
      delay = firstRetryMs
      options.onConnection("open")
    })
    for (const name of options.names) {
      current.addEventListener(name, (event) => {
        if (
          !(event instanceof MessageEvent) ||
          typeof event.data !== "string"
        ) {
          return
        }
        const typed: MessageEvent<string> = event
        if (options.onFrame(name, typed) === "stop") {
          stopped = true
          current.close()
          options.onConnection("closed")
        }
      })
    }
    current.addEventListener("error", () => {
      if (stopped) return
      options.onConnection("connecting")
      if (current.readyState !== EventSource.CLOSED) return
      if (options.probe === undefined) return scheduleConnect()
      void probeStatus(options.probe()).then((status) => {
        if (stopped) return
        if (reconnectAction(status) === "stop") {
          stopped = true
          options.onConnection("not_found")
        } else {
          scheduleConnect()
        }
      })
    })
  }

  connect()
  return () => {
    stopped = true
    clearTimeout(timer)
    source?.close()
  }
}

/**
 * The state of one run, built from its stream. The stream starts again when
 * `runId` changes, but the state does not reset, so the caller passes
 * `key={runId}` to the component that uses it.
 */
export function useRunStream(runId: string): {
  view: RunView
  connection: Connection
} {
  const [view, dispatch] = React.useReducer(
    reduceRunView,
    undefined,
    initialRunView,
  )
  const [connection, setConnection] = React.useState<Connection>("connecting")
  const lastSeq = React.useRef(0)
  React.useEffect(() => {
    lastSeq.current = view.lastSeq
  })

  React.useEffect(
    () =>
      openStream({
        url: () => runStreamUrl(runId, lastSeq.current),
        names: runEventNames,
        probe: () => runProbeUrl(runId),
        onFrame: (name, event) => {
          const frame = parseRunFrame(name, event.data)
          if (frame === null) return "continue"
          dispatch({ ...frame, at: Date.now() })
          // No reconnect after `end`: the run is over.
          return frame.data.type === "end" ? "stop" : "continue"
        },
        onConnection: setConnection,
      }),
    [runId],
  )

  return { view, connection }
}

/** The stream state of one earlier run of a chat. */
export type ChainStream = { view: RunView; connection: Connection }

type ChainAction =
  | { runId: string; frame: RunStreamFrame }
  | { runId: string; connection: Connection }

function reduceChainStreams(
  streams: ReadonlyMap<string, ChainStream>,
  action: ChainAction,
): ReadonlyMap<string, ChainStream> {
  const old = streams.get(action.runId) ?? {
    view: initialRunView(),
    connection: "connecting" as const,
  }
  const next = new Map(streams)
  next.set(
    action.runId,
    "frame" in action
      ? { ...old, view: reduceRunView(old.view, action.frame) }
      : { ...old, connection: action.connection },
  )
  return next
}

/**
 * The states of the earlier runs of a chat, by run id (interactive session
 * spec 5.1). Each earlier run has ended, so each stream sends its stored
 * events, then `end`, and closes. A run whose stream has not ended is not in
 * the map yet, so the caller can wait for all of them.
 */
export function useChainStreams(
  runIds: readonly string[],
): ReadonlyMap<string, ChainStream> {
  const [streams, dispatch] = React.useReducer(
    reduceChainStreams,
    new Map<string, ChainStream>(),
  )
  const ids = runIds.join(",")
  React.useEffect(() => {
    if (ids === "") return
    const stops = ids.split(",").map((runId) => {
      // An ended run sends all its events at once, so a reconnect starts
      // from the last one that came.
      let lastSeq = 0
      return openStream({
        url: () => runStreamUrl(runId, lastSeq),
        names: runEventNames,
        probe: () => runProbeUrl(runId),
        onFrame: (name, event) => {
          const frame = parseRunFrame(name, event.data)
          if (frame === null) return "continue"
          if (frame.id !== undefined) lastSeq = Math.max(lastSeq, frame.id)
          dispatch({ runId, frame: { ...frame, at: Date.now() } })
          return frame.data.type === "end" ? "stop" : "continue"
        },
        onConnection: (connection) => dispatch({ runId, connection }),
      })
    })
    return () => {
      for (const stop of stops) stop()
    }
  }, [ids])
  return streams
}

/**
 * The live runs: queued, running and waiting. `onRunChange` runs for each
 * `run` frame, so the caller can refresh its stored lists. A `workspace`
 * frame refreshes the caches that show the workspace. `onResync` runs for
 * each snapshot after the first: runs that ended while the stream was down
 * sent no `run` frame.
 */
export function useLiveRuns(
  onRunChange?: (run: ApiLiveRun) => void,
  onResync?: () => void,
): {
  runs: ApiLiveRun[]
  connection: Connection
} {
  const [runs, dispatch] = React.useReducer(reduceLiveRuns, initialLiveRuns)
  const [connection, setConnection] = React.useState<Connection>("connecting")
  const client = useQueryClient()
  const callback = React.useRef(onRunChange)
  const resyncCallback = React.useRef(onResync)
  React.useEffect(() => {
    callback.current = onRunChange
    resyncCallback.current = onResync
  })

  React.useEffect(() => {
    const isResync = snapshotWatch()
    return openStream({
      url: () => "/api/events",
      names: liveEventNames,
      onFrame: (name, event) => {
        const frame = parseLiveFrame(name, event.data)
        if (frame === null) return "continue"
        dispatch(frame)
        if (frame.type === "run") callback.current?.(frame.run)
        // The end kept the workspace after the `run` frame of the end, so
        // the run row has its keep time only now. Only the caches that show
        // the workspace load again.
        if (frame.type === "workspace") {
          workspaceChanged(client, {
            runId: frame.runId,
            agentId: frame.agentId,
          })
        }
        // A write of the ticket loop: the Tickets card reads its lists again.
        if (frame.type === "tickets") void refresh(client, keys.tickets)
        if (isResync(frame)) resyncCallback.current?.()
        return "continue"
      },
      onConnection: setConnection,
    })
  }, [client])

  return { runs, connection }
}
