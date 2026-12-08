// Recovery at start (spec 5.5, T31). A run that a crash or a stop for a
// deploy left in `running` has three stores: a prefix of its event log, the
// session in the session store, and the tool call ledger. The executor
// saves the mapper state only at the end of a stream, so after a kill the
// log is the truth. This file rebuilds the stream state from the log, ends
// what the kill cut off, and says how the executor goes on. The executor
// (platform/runs/executor.ts) calls it in the claim of the run, before any
// stream starts. The executor settles the interrupted calls later, after the
// sandbox of the run starts again, because the reconcile of a sandbox tool
// reads the record of its call there and can wait for a command (M4 6.5).
//
// A follow-up that stopped before its checkpoint starts again from a new copy
// (interactive session 5.2): its stream made no step, so nothing is lost.
//
// Each write here is safe to do two times, so a second crash during the
// recovery leaves a run that the next start recovers.

import { passedCheckpoint } from "../db/chains"
import { listToolCalls } from "../db/ledger"
import {
  addCutRunningMs,
  appendServiceEvents,
  appendStepEnd,
  getRun,
  readEventLog,
  readEventsAfter,
  setRunSession,
  type LoggedEvent,
  type RunRecord,
} from "../db/runs"
import { markWorkspaceCopyPending } from "../db/workspaces"
import { isAgentTool, type MapperState } from "../runtime/map-events"
import {
  answeredPrompt,
  resumedMapperState,
  resumePrompt,
  savedMapperState,
  stoppedSubagentsPrompt,
} from "./approvals"
import { followUpMapperState, isFollowUpKind } from "./chain"

import type {
  AttachmentRef,
  StepEndEvent,
  StepKind,
  StoredEvent,
} from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"

/**
 * The first message of a recovered stream, after the notes of the
 * interrupted calls. The model sees the session as the kill left it.
 */
export const recoveryPrompt =
  "The service stopped during this run and started again. Go on with the task from where it stopped."

/**
 * The last line of the first message of a recovered stream, for an agent
 * with a workspace (M4 6.5).
 */
export const workspaceLine =
  "The workspace is as the stop left it. Check its state before you go on."

/**
 * The line instead of that one when the volume of the run was gone at the
 * resume, and the run got a new one.
 */
export const lostWorkspaceLine =
  "The workspace of this run was lost, so the run has a new one. The files that earlier steps changed are gone. Check its state before you go on."

/** A step end that the kill cut off, for the log and the step row. */
export type CutStep = Pick<
  StepEndEvent,
  "step" | "kind" | "status" | "durationMs"
>

export type RebuiltStream = {
  /** The session of the last run.start. Null when the log has none. */
  sessionId: string | null
  /** The state that the next stream goes on from. */
  mapperState: MapperState
  /**
   * The steps to end, in step order: a text or thinking step stops, and a
   * tool step with a result ends as that result.
   */
  stepEnds: CutStep[]
  /** The steers that the model never read, in order. */
  openSteers: { id: string; text: string; attachments?: AttachmentRef[] }[]
  /**
   * The notes after the last run.start: steers that an earlier stop or
   * recovery carried over, and that no stream has read since.
   */
  carriedNotes: string[]
  /**
   * False when the owner answered after the last run.start: the claim of a
   * resume moved the run, and its stream never began.
   */
  streamedAfterAnswer: boolean
}

type OpenStep = {
  step: number
  kind: StepKind
  toolName?: string
  toolUseId?: string
  /** The step is a step of a subagent. */
  sub: boolean
  at: Date
  result?: { isError: boolean; at: Date }
}

function sinceMs(from: Date, to: Date): number {
  return Math.max(0, to.getTime() - from.getTime())
}

/**
 * Rebuilds the stream state from the log, as the mapper would hold it at
 * the last stored event. `saved` is the mapper state that the run saved at
 * the end of its last stream, or that a fork stored. What the log has after
 * it is newer.
 */
export function rebuildStream(
  log: readonly LoggedEvent[],
  saved: MapperState | null,
): RebuiltStream {
  let sessionId: string | null = null
  let lastRunStart: Date | null = null
  let lastRunStartSeq = 0
  let lastAnswerSeq = 0
  let maxSeq = 0
  let maxStep = 0
  let cost: { totalUsd: number; seq: number } | null = null
  const open = new Map<number, OpenStep>()
  const stepOfTool = new Map<string, number>()
  // The background Agent calls whose subagent ran at the stop. The saved
  // state knows which of its calls ended. The log does not show the end of
  // a subagent, so each background Agent call after the saved state counts
  // as one that ran. The stop killed it with `claude`, and a resume does not
  // bring it back (spec M4 4.4), so the first message of the resume names it.
  const savedNextSeq = saved?.nextSeq ?? 1
  const backgroundAgents = new Set(saved?.backgroundAgents ?? [])
  let unsure = saved?.backgroundAgentsUnsure === true
  // The calls of subagents. The main model never saw their ids.
  const subagentCalls = new Set<string>()
  const steers: RebuiltStream["openSteers"] = []
  const readSteers = new Set<string>()
  const notes: { seq: number; text: string }[] = []
  const endedSteers = new Set<string>()

  for (const { event, at } of log) {
    maxSeq = Math.max(maxSeq, event.seq)
    switch (event.type) {
      case "run.start":
        // A stream after the saved state is a resume or a fork, and its
        // first message named the subagents that the stop before it ended.
        // Its own background calls come after it in the log.
        if (event.seq >= savedNextSeq) {
          backgroundAgents.clear()
          unsure = false
        }
        sessionId = event.sessionId
        lastRunStart = at
        lastRunStartSeq = event.seq
        break
      case "step.start":
        maxStep = Math.max(maxStep, event.step)
        // A waiting tool step starts again at the resume, as in the mapper.
        open.set(event.step, {
          step: event.step,
          kind: event.kind,
          toolName: event.toolName,
          toolUseId: event.toolUseId,
          sub: event.parentToolUseId !== undefined,
          at,
        })
        if (event.kind === "tool") {
          stepOfTool.set(event.toolUseId, event.step)
          if (event.parentToolUseId !== undefined) {
            subagentCalls.add(event.toolUseId)
          }
        }
        break
      case "step.end":
        open.delete(event.step)
        break
      case "tool.input":
        if (
          isAgentTool(event.toolName) &&
          event.input.run_in_background === true &&
          event.seq >= savedNextSeq &&
          !subagentCalls.has(event.toolUseId)
        ) {
          backgroundAgents.add(event.toolUseId)
          unsure = true
        }
        break
      case "tool.result": {
        const step = event.step ?? stepOfTool.get(event.toolUseId)
        const found = step === undefined ? undefined : open.get(step)
        if (found !== undefined) {
          found.result = { isError: event.isError, at }
        }
        break
      }
      case "cost":
        cost = { totalUsd: event.totalCostUsd, seq: event.seq }
        break
      case "result":
        // A sandbox stream gives no cost: its cost is in the records of the
        // model proxy (M4 6.11).
        if (event.totalCostUsd !== null) {
          cost = { totalUsd: event.totalCostUsd, seq: event.seq }
        }
        break
      case "approval.update":
        lastAnswerSeq = event.seq
        break
      case "steer":
        steers.push({
          id: event.id,
          text: event.text,
          ...(event.attachments && { attachments: event.attachments }),
        })
        break
      case "note":
        notes.push({ seq: event.seq, text: event.text })
        endedSteers.add(event.id)
        break
      case "steer.read":
        readSteers.add(event.id)
        endedSteers.add(event.id)
        break
      case "steer.remove":
      case "steer.drop":
        endedSteers.add(event.id)
        break
      case "steer.now":
        // A steer that the runner pushed again is open until its next
        // read. A held steer is in the session history, and stays read
        // (interactive session spec 5.3).
        for (const id of event.resent) endedSteers.delete(id)
        break
      default:
        break
    }
  }

  const lastAt = log.at(-1)?.at ?? new Date(0)
  // A step counts from its start, or from the last resume when it waited.
  const startOf = (step: OpenStep, end: Date): Date => {
    if (lastRunStart === null || lastRunStart > end) return step.at
    return step.at > lastRunStart ? step.at : lastRunStart
  }
  const stepEnds: CutStep[] = []
  const waitingTools: MapperState["waitingTools"] = []
  for (const step of [...open.values()].toSorted((a, b) => a.step - b.step)) {
    // The subagent of a call that a stop cut is gone, and no result comes
    // for its calls. The Agent call above it waits as a call of the model.
    if (step.kind !== "tool" || (step.sub && step.result === undefined)) {
      stepEnds.push({
        step: step.step,
        kind: step.kind,
        status: "stopped",
        durationMs: sinceMs(startOf(step, lastAt), lastAt),
      })
    } else if (step.result !== undefined) {
      stepEnds.push({
        step: step.step,
        kind: "tool",
        status: step.result.isError ? "error" : "done",
        durationMs: sinceMs(startOf(step, step.result.at), step.result.at),
      })
    } else {
      waitingTools.push({
        step: step.step,
        toolName: step.toolName ?? "",
        toolUseId: step.toolUseId ?? "",
      })
    }
  }

  const costIsNewer = cost !== null && cost.seq >= savedNextSeq
  return {
    sessionId,
    mapperState: {
      nextSeq: Math.max(maxSeq + 1, savedNextSeq),
      nextStep: Math.max(maxStep + 1, saved?.nextStep ?? 1),
      costBaselineUsd:
        cost !== null && (costIsNewer || saved === null)
          ? cost.totalUsd
          : (saved?.costBaselineUsd ?? 0),
      waitingTools,
      ...(backgroundAgents.size === 0
        ? {}
        : {
            backgroundAgents: [...backgroundAgents],
            ...(unsure ? { backgroundAgentsUnsure: true } : {}),
          }),
    },
    stepEnds,
    openSteers: steers
      .filter((steer) => !endedSteers.has(steer.id))
      .map(({ attachments, ...steer }) =>
        attachments && !readSteers.has(steer.id)
          ? { ...steer, attachments }
          : steer,
      ),
    carriedNotes: notes
      .filter((note) => note.seq > lastRunStartSeq)
      .map((note) => note.text),
    streamedAfterAnswer: lastRunStartSeq > lastAnswerSeq,
  }
}

/** How the executor goes on with a recovered run. */
export type RecoveryPlan =
  /** The run died before its first event: it starts again. */
  | { kind: "start" }
  /** A retry from the failed step died before its fork began: it forks again. */
  | { kind: "fork" }
  /**
   * A follow-up died before its checkpoint: it copies the workspace that it
   * continues again, and forks that session again with the same message.
   */
  | {
      kind: "refork"
      run: RunRecord
      /** The lines after the message: the steers of the owner, in order. */
      carried: string
      events: StoredEvent[]
    }
  | {
      kind: "resume"
      run: RunRecord
      sessionId: string
      mapperState: MapperState
      prompt: string
      events: StoredEvent[]
    }
  | { kind: "fail"; message: string; events: StoredEvent[] }

/**
 * Recovers one run in `running` that no process runs. The caller makes
 * sure that no stream of the run is live. `events` are the events that the
 * recovery wrote, for the live views.
 */
export async function recoverRun(
  db: Db,
  run: RunRecord,
): Promise<RecoveryPlan> {
  // The time limit counts the stream that the kill cut off.
  await addCutRunningMs(db, run.id)
  const log = await readEventLog(db, run.id)
  const saved = savedMapperState(run.mapperState)
  const rebuilt = rebuildStream(log, saved)
  const maxSeq = log.at(-1)?.event.seq ?? 0
  // The last event of a stream. The service writes a `sandbox` event at the
  // open of the workspace (interactive session 5.7), before any stream, so
  // a run whose only events are `sandbox` events never started its stream.
  const streamSeq =
    log.findLast(({ event }) => event.type !== "sandbox")?.event.seq ?? 0

  if (
    run.continues !== null &&
    isFollowUpKind(run) &&
    !(await passedCheckpoint(db, run.id))
  ) {
    // A platform tool can write its call before the stream stores its step.
    // That call took effect, so the same message must not run again by
    // itself, as for a start (below).
    if ((await listToolCalls(db, run.id)).length > 0) {
      return {
        kind: "fail",
        message:
          "The service stopped in the first turn of the follow-up, after a tool call took effect, so the follow-up cannot start again by itself. Retry it from the start.",
        events: [],
      }
    }
    return await refork(db, run, run.continues, log, maxSeq)
  }

  if (rebuilt.sessionId === null) {
    // No run.start, so the session of the stream is not known. With no
    // tool call, nothing took effect, and the run can start again.
    const calls = await listToolCalls(db, run.id)
    if (calls.length === 0 && run.sessionId === null && streamSeq === 0) {
      return { kind: "start" }
    }
    // A fork has the copied steps in its log, below the saved nextSeq.
    if (
      calls.length === 0 &&
      run.sessionId !== null &&
      saved !== null &&
      streamSeq < saved.nextSeq
    ) {
      return { kind: "fork" }
    }
    return {
      kind: "fail",
      message:
        "The service stopped before the run stored its session, so the run cannot resume. Retry it from the start.",
      events: [],
    }
  }

  // The steps that the kill cut off end in the log and in their rows.
  let seq = rebuilt.mapperState.nextSeq
  for (const end of rebuilt.stepEnds) {
    await appendStepEnd(db, run.id, { type: "step.end", ...end, seq: seq++ })
  }
  await setRunSession(db, run.id, {
    sessionId: rebuilt.sessionId,
    mapperState: { ...rebuilt.mapperState, nextSeq: seq },
  })
  // The run goes on, so a steer that the model never read is not lost: it
  // becomes a note with the same id, and the first message of the resume
  // carries it, with its attachments (interactive session spec 5.5). The
  // note closes the steer, so no later recovery reads it as open, and the
  // model gets each steer one time.
  if (rebuilt.openSteers.length > 0) {
    await appendServiceEvents(
      db,
      run.id,
      rebuilt.openSteers.map(({ id, text, attachments }) => ({
        type: "note" as const,
        id,
        text,
        ...(attachments && { attachments }),
      })),
    )
  }
  const events = await readEventsAfter(db, run.id, maxSeq)
  const current = await getRun(db, run.id)
  if (current === null) throw new Error(`The run ${run.id} is gone.`)
  const mapperState = savedMapperState(current.mapperState)
  if (mapperState === null) {
    throw new Error(`The run ${run.id} lost its saved stream state.`)
  }
  return {
    kind: "resume",
    run: current,
    sessionId: rebuilt.sessionId,
    mapperState: resumedMapperState(mapperState),
    prompt: await promptOf(db, run.id, rebuilt, mapperState),
    events,
  }
}

// A stream that began has the notes of the owner in its transcript, so the
// model gets the line about the restart, and the steers that no stream read.
// A resume whose stream never began gets the first message that it would
// have had: the answered approvals and every note after the answer. Both
// name the background subagents that the stop ended.
async function promptOf(
  db: Db,
  runId: string,
  rebuilt: RebuiltStream,
  mapperState: MapperState,
): Promise<string> {
  const notes = rebuilt.streamedAfterAnswer
    ? resumePrompt(
        [],
        [
          ...rebuilt.carriedNotes,
          ...rebuilt.openSteers.map((steer) => steer.text),
        ],
      )
    : await answeredPrompt(db, runId)
  return [notes, stoppedSubagentsPrompt(mapperState), recoveryPrompt]
    .filter((part) => part !== "")
    .join("\n\n")
}

// A follow-up before its checkpoint (interactive session 5.2). A command of
// `claude` in the sandbox can run before the service stores its step, so the
// volume goes and the copy starts again. The new fork of the session reads no
// steer of the cut stream, so every steer that the owner did not remove goes
// after the message, also one that the cut stream read.
async function refork(
  db: Db,
  run: RunRecord,
  continues: string,
  log: readonly LoggedEvent[],
  maxSeq: number,
): Promise<RecoveryPlan> {
  const source = await getRun(db, continues)
  if (source?.sessionId == null) {
    return {
      kind: "fail",
      message:
        "The service stopped before the follow-up passed its first step, and the run that it continues has no session now. Send the message again.",
      events: [],
    }
  }
  const texts = new Map<string, string>()
  const refs = new Map<string, AttachmentRef[]>()
  const closed = new Set<string>()
  const gone = new Set<string>()
  for (const { event } of log) {
    switch (event.type) {
      case "steer":
        texts.set(event.id, event.text)
        if (event.attachments) refs.set(event.id, event.attachments)
        break
      case "note":
        texts.set(event.id, event.text)
        closed.add(event.id)
        break
      case "steer.read":
        closed.add(event.id)
        break
      case "steer.remove":
      case "steer.drop":
        gone.add(event.id)
        break
      default:
        break
    }
  }
  const kept = [...texts].filter(([id]) => !gone.has(id))
  // A steer that no stream read becomes a note with the same id, as at a
  // resume, so no later recovery reads it as open.
  const open = kept.filter(([id]) => !closed.has(id))
  if (open.length > 0) {
    await appendServiceEvents(
      db,
      run.id,
      open.map(([id, text]) => {
        const attachments = refs.get(id)
        return {
          type: "note" as const,
          id,
          text,
          ...(attachments && { attachments }),
        }
      }),
    )
  }
  const events = await readEventsAfter(db, run.id, maxSeq)
  const lastSeq = events.at(-1)?.seq ?? maxSeq
  await setRunSession(db, run.id, {
    sessionId: source.sessionId,
    mapperState: { ...followUpMapperState(source), nextSeq: lastSeq + 1 },
  })
  await markWorkspaceCopyPending(db, run.id)
  const current = await getRun(db, run.id)
  if (current === null) throw new Error(`The run ${run.id} is gone.`)
  return {
    kind: "refork",
    run: current,
    carried: resumePrompt(
      [],
      kept.map(([, text]) => text),
    ),
    events,
  }
}
