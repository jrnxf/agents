// The fork of a failed run from a step (spec 5.8), which two retries share:
// the retry of a run from its failed step (retry.ts), and the continue of a
// failed ticket attempt (retry from a workspace spec 4.2). The new run
// resumes a fork of the failed session. The steps before the step it goes on
// from are copied into the new run and marked as reused: a copy, not a
// reference to the failed run, so the new run has one log and one stream
// that a client replays alone.

import { readEventsAfter, type RunFork, type StepRecord } from "../db/runs"
import { savedMapperState } from "../runs/approvals"

import type { StoredEvent } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { RunRecord, StepWrite } from "../db/runs"

/**
 * The events of the reused steps, with seq 1 to n. Only what draws a step
 * is copied: its start (marked as reused), its tool input and result, and
 * its end. Usage and cost stay with the failed run, so the new run counts
 * only its own spend. Approvals, steers and notes stay too: their ids
 * belong to the failed run, and its answers do not carry over.
 */
export function reusedEvents(
  events: readonly StoredEvent[],
  failedStep: number,
): StoredEvent[] {
  const copied: StoredEvent[] = []
  for (const event of events) {
    switch (event.type) {
      case "step.start":
        if (event.step < failedStep) {
          copied.push({ ...event, reused: true, seq: copied.length + 1 })
        }
        break
      case "tool.input":
      case "step.end":
        if (event.step < failedStep) {
          copied.push({ ...event, seq: copied.length + 1 })
        }
        break
      case "tool.result":
        if (event.step !== null && event.step < failedStep) {
          copied.push({ ...event, seq: copied.length + 1 })
        }
        break
      default:
        break
    }
  }
  return copied
}

/** The rows of the reused steps, with no tokens and no cost (see above). */
export function reusedStepRows(
  steps: readonly StepRecord[],
  failedStep: number,
): StepWrite[] {
  return steps
    .filter((step) => step.step < failedStep)
    .map((step) => ({
      step: step.step,
      kind: step.kind,
      status: step.status,
      ...(step.toolName === null ? {} : { toolName: step.toolName }),
      ...(step.toolUseId === null ? {} : { toolUseId: step.toolUseId }),
      ...(step.parentToolUseId === null
        ? {}
        : { parentToolUseId: step.parentToolUseId }),
      ...(step.durationMs === null ? {} : { durationMs: step.durationMs }),
    }))
}

export type StepFork = {
  fork: RunFork
  /** The step that the new run starts at. */
  step: number
  /** The step numbers that the new run copies from the failed run. */
  reusedSteps: number[]
}

/**
 * The step that a fork goes on from: the failed step. A run that failed
 * with no step (a failure of the platform ends a run with no failed step,
 * though it made steps) goes on after its last stored step, when `orLast`
 * allows it. Null when the run has no such step.
 */
export function forkStepOf(
  failed: Pick<RunRecord, "failedStep">,
  steps: readonly StepRecord[],
  orLast: boolean,
): number | null {
  if (failed.failedStep !== null) return failed.failedStep
  if (!orLast) return null
  return Math.max(0, ...steps.map((step) => step.step)) + 1
}

/**
 * The fork of `failed` from `step`: its session, its saved stream state, and
 * the copied events and rows of the steps before `step`. Null when the run
 * has no session or no valid saved stream state.
 */
export async function stepFork(
  db: Db,
  failed: Pick<RunRecord, "id" | "sessionId" | "mapperState">,
  steps: readonly StepRecord[],
  step: number,
): Promise<StepFork | null> {
  const mapperState = savedMapperState(failed.mapperState)
  if (failed.sessionId === null || mapperState === null) return null
  const events = reusedEvents(await readEventsAfter(db, failed.id, 0), step)
  const rows = reusedStepRows(steps, step)
  return {
    step,
    reusedSteps: rows.map((row) => row.step),
    fork: {
      sessionId: failed.sessionId,
      // The costBaseline stays: a fork goes on from the totals of the last
      // result that the failed session saved.
      mapperState: {
        ...mapperState,
        nextSeq: events.length + 1,
        nextStep: step,
        waitingTools: [],
      },
      events,
      steps: rows,
    },
  }
}
