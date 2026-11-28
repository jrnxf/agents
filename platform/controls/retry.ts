// Retry a failed run (spec 5.8). Both modes make a new run with the trigger
// `retry` and a link to the failed run, and both go through the queue of
// the executor, so the live-run limit holds. The failed run does not change:
// this module only reads it.
//
// - From the failed step: the new run resumes a fork of the failed session
//   (`resume` with `forkSession: true`). The steps before the failed step
//   are copied into the new run and marked as reused. A copy, not a
//   reference to the failed run, so the new run has one log and one stream
//   that a client replays alone. The new attempt keeps the number of the
//   failed step.
// - From the start: a new run with the same input and a new session.

import {
  getRunWithSteps,
  readEventsAfter,
  type RunFork,
  type RunRecord,
  type StepRecord,
  type StepWrite,
} from "../db/runs"
import type { Db } from "../db/pool"
import { savedMapperState } from "../runs/approvals"
import { RunRejectedError, type Executor } from "../runs/executor"
import type { Json, StoredEvent } from "../runtime/events"

export type RetryFrom = "step" | "start"

/** The trigger detail of a retry. The run view reads it for its marker. */
export type RetryDetail = {
  from: RetryFrom
  retryOfNumber: number
  /** The failed step that the new attempt starts at. Null from the start. */
  step: number | null
  /** The step numbers that the new run copied from the failed run. */
  reusedSteps: number[]
}

export class RetryError extends Error {
  readonly reason: "not_found" | "conflict"

  constructor(reason: "not_found" | "conflict", message: string) {
    super(message)
    this.name = "RetryError"
    this.reason = reason
  }
}

export type Retrier = {
  /**
   * Queues a retry of a failed run and resolves with the new run. Each call
   * makes a new run: a second retry of one failed run forks the same failed
   * session again. Throws RetryError for an unknown run, for a run that did
   * not fail, and for a retry from the step with no step or session to go
   * on from.
   */
  retry(runId: string, from: RetryFrom): Promise<RunRecord>
}

/**
 * The events of the reused steps, with seq 1 to n. Only what draws a step
 * is copied: its start (marked as reused), its tool input and result, and
 * its end. Usage and cost stay with the failed run, so the new run counts
 * only its own spend. Approvals, steers and notes stay too: their ids
 * belong to the failed run, and its answers do not carry over.
 */
export function reusedEvents(
  events: readonly StoredEvent[],
  failedStep: number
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
  failedStep: number
): StepWrite[] {
  return steps
    .filter((step) => step.step < failedStep)
    .map((step) => ({
      step: step.step,
      kind: step.kind,
      status: step.status,
      ...(step.toolName === null ? {} : { toolName: step.toolName }),
      ...(step.toolUseId === null ? {} : { toolUseId: step.toolUseId }),
      ...(step.durationMs === null ? {} : { durationMs: step.durationMs }),
    }))
}

export function createRetrier(deps: { db: Db; executor: Executor }): Retrier {
  const { db, executor } = deps

  async function submit(
    failed: RunRecord,
    detail: RetryDetail,
    fork?: RunFork
  ): Promise<RunRecord> {
    try {
      return await executor.submit({
        agentId: failed.agentId,
        trigger: { kind: "retry", detail: detail satisfies Json },
        input: failed.input,
        retryOf: failed.id,
        fork,
      })
    } catch (error) {
      // The run is there, but its agent is gone or is a placeholder now.
      if (error instanceof RunRejectedError && error.reason !== "closed") {
        throw new RetryError("conflict", error.message)
      }
      throw error
    }
  }

  return {
    async retry(runId, from) {
      const found = await getRunWithSteps(db, runId)
      if (found === null) {
        throw new RetryError("not_found", `No run with id "${runId}".`)
      }
      const { run: failed, steps } = found
      // Spec 5.8 names failed runs only. A cancel is the choice of the
      // owner, so a cancelled run gets a new start, not a retry.
      if (failed.state !== "failed") {
        throw new RetryError(
          "conflict",
          `Only a failed run can be retried. This run is ${failed.state}.`
        )
      }
      if (from === "start") {
        return submit(failed, {
          from,
          retryOfNumber: failed.number,
          step: null,
          reusedSteps: [],
        })
      }

      const failedStep = failed.failedStep
      const mapperState = savedMapperState(failed.mapperState)
      if (
        failedStep === null ||
        failed.sessionId === null ||
        mapperState === null
      ) {
        throw new RetryError(
          "conflict",
          "The run failed before a step it can go on from. Retry it from the start."
        )
      }
      const events = reusedEvents(
        await readEventsAfter(db, failed.id, 0),
        failedStep
      )
      const rows = reusedStepRows(steps, failedStep)
      return submit(
        failed,
        {
          from,
          retryOfNumber: failed.number,
          step: failedStep,
          reusedSteps: rows.map((row) => row.step),
        },
        {
          sessionId: failed.sessionId,
          // The costBaseline stays: a fork goes on from the totals of the
          // last result that the failed session saved.
          mapperState: {
            ...mapperState,
            nextSeq: events.length + 1,
            nextStep: failedStep,
            waitingTools: [],
          },
          events,
          steps: rows,
        }
      )
    },
  }
}
