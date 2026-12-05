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
//
// A run with a workspace (M4 6.5): the retry from the failed step starts on
// a copy of the volume of the failed run. The executor makes the copy at the
// first start of the new run, so its run row is there first and the sweeper
// leaves the copy. This module only checks that the copy can work:
//
// - The volume must be there. After the keep time it is gone, and only the
//   retry from the start can run. That one makes a new workspace.
// - The volume must fit the disk limit of the agent now. A copy over the
//   limit fails at the first measure of its run (M4 6.9), so it would fail
//   again at once. A raise of `workspace.limits.diskGb` lets it pass.
//
// The owner waits for the check, so each Podman command of it has a time
// limit. A command that passes it is killed, and the retry fails with no run.

import {
  getRunWithSteps,
  readEventsAfter,
  type RunFork,
  type RunRecord,
  type StepRecord,
  type StepWrite,
} from "../db/runs"
import type { Db } from "../db/pool"
import { getWorkspace } from "../db/workspaces"
import { pickRunModel, RunModelError, type Effort } from "../define"
import type { Registry } from "../registry"
import { savedMapperState } from "../runs/approvals"
import { RunRejectedError, type Executor } from "../runs/executor"
import type { Json, StoredEvent } from "../runtime/events"
import { LIST_LIMIT_MS, MEASURE_LIMIT_MS, type Sandbox } from "../sandbox"

const GIB = 1024 ** 3

/**
 * True for a volume over the disk limit of its agent. Its copy would fail at
 * the first measure of the new run (M4 6.9).
 */
export function overDiskLimit(bytes: number, diskGb: number): boolean {
  return bytes > diskGb * GIB
}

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

type RetryErrorReason = "not_found" | "bad_request" | "conflict" | "unavailable"

export class RetryError extends Error {
  /**
   * `bad_request`: the body named a model that the agent does not allow.
   * `unavailable`: Podman failed, and a later try can work.
   */
  readonly reason: RetryErrorReason

  constructor(reason: RetryErrorReason, message: string) {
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
  retry(
    runId: string,
    from: RetryFrom,
    choice?: RetryChoice
  ): Promise<RunRecord>
}

/**
 * The model and the effort that the body of a retry names (interactive
 * session spec 5.6). Each one defaults to that of the failed run.
 */
export type RetryChoice = { model?: string; effort?: Effort }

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
      ...(step.parentToolUseId === null
        ? {}
        : { parentToolUseId: step.parentToolUseId }),
      ...(step.durationMs === null ? {} : { durationMs: step.durationMs }),
    }))
}

// A model that the agent does not allow: a 400 for a model of the body, a
// 409 for the model of the failed run.
function retryModelError(error: unknown): unknown {
  if (!(error instanceof RunModelError)) return error
  return new RetryError(
    error.reason === "not_allowed" ? "bad_request" : "conflict",
    error.message
  )
}

export type RetrierDeps = {
  db: Db
  executor: Executor
  /** For the disk limit of the agent of a run with a workspace. */
  registry: Pick<Registry, "getAgent">
  /** The sandboxes of the runs. With none, a workspace cannot be copied. */
  sandbox?: Sandbox
  /** Default: `LIST_LIMIT_MS` and `MEASURE_LIMIT_MS`. */
  limits?: { listMs: number; measureMs: number }
}

export function createRetrier(deps: RetrierDeps): Retrier {
  const { db, executor, registry, sandbox } = deps
  const limits = deps.limits ?? {
    listMs: LIST_LIMIT_MS,
    measureMs: MEASURE_LIMIT_MS,
  }

  // Throws when the workspace of a failed run cannot be copied for a retry
  // from its failed step. A run with no workspace passes.
  async function checkCopy(failed: RunRecord): Promise<void> {
    const row = await getWorkspace(db, failed.id)
    if (row === null) return
    const gone = new RetryError(
      "conflict",
      "The workspace of the run is gone, so its work cannot be copied. Retry it from the start, which makes a new workspace."
    )
    if (row.state === "removed" || sandbox === undefined) throw gone
    const from = sandbox
    // A Podman error, or no answer in time, says nothing about the volume.
    async function podman<T>(work: () => Promise<T>): Promise<T> {
      try {
        return await work()
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        throw new RetryError(
          "unavailable",
          `The workspace of the failed run could not be checked: ${text.split("\n")[0]}`
        )
      }
    }
    const list = await podman(() => from.list({ timeLimitMs: limits.listMs }))
    const found = list.some(
      (entry) => entry.kind === "volume" && entry.runId === failed.id
    )
    if (!found) throw gone
    const diskGb = registry.getAgent(failed.agentId)?.workspace?.limits.diskGb
    if (diskGb === undefined) return
    const bytes = await podman(() =>
      from.volumeBytes(failed.id, { timeLimitMs: limits.measureMs })
    )
    if (overDiskLimit(bytes, diskGb)) {
      throw new RetryError(
        "conflict",
        `The workspace of the run holds ${(bytes / GIB).toFixed(1)} GB, over the disk limit of ${diskGb} GB, so a copy would fail at once. Retry it from the start, or raise workspace.limits.diskGb.`
      )
    }
  }

  // The model of the retry: the one of the body, else the one of the failed
  // run. Null when neither picked one: the retry then uses the model that
  // its agent has. An agent that is gone fails at the submit.
  function modelOf(failed: RunRecord, choice: RetryChoice): string | null {
    const agent = registry.getAgent(failed.agentId)
    if (agent === undefined) return null
    try {
      return pickRunModel(agent, choice.model, failed.model)
    } catch (error) {
      throw retryModelError(error)
    }
  }

  async function submit(
    failed: RunRecord,
    choice: { model: string | null; effort?: Effort },
    detail: RetryDetail,
    fork?: RunFork
  ): Promise<RunRecord> {
    const { model } = choice
    const effort = choice.effort ?? failed.effort ?? undefined
    try {
      return await executor.submit({
        agentId: failed.agentId,
        trigger: { kind: "retry", detail: detail satisfies Json },
        input: failed.input,
        groupKey: failed.groupKey ?? undefined,
        retryOf: failed.id,
        fork,
        ...(model === null ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
      })
    } catch (error) {
      // The agent changed after the check of modelOf.
      if (error instanceof RunModelError) {
        throw new RetryError("conflict", error.message)
      }
      // The run is there, but its agent is gone or is a placeholder now. A
      // stop or a check that could not decide is a 503 at the route.
      if (
        error instanceof RunRejectedError &&
        error.reason !== "closed" &&
        error.reason !== "unavailable"
      ) {
        throw new RetryError("conflict", error.message)
      }
      throw error
    }
  }

  return {
    async retry(runId, from, choice = {}) {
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
      // A ticket run has one claim, and the claim names one run (ticket
      // loop spec 5.3). A retry here would make a second run outside the
      // claim, so the ticket's own retry is the one way.
      if (failed.trigger.kind === "ticket") {
        throw new RetryError(
          "conflict",
          "This run is a ticket run. Retry it from its ticket, which checks the ticket and its pull requests first."
        )
      }
      // Before the copy check, which can take seconds: a bad model gets
      // its own answer at once.
      const picked = { ...choice, model: modelOf(failed, choice) }
      if (from === "start") {
        return submit(failed, picked, {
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
      await checkCopy(failed)
      const events = reusedEvents(
        await readEventsAfter(db, failed.id, 0),
        failedStep
      )
      const rows = reusedStepRows(steps, failedStep)
      return submit(
        failed,
        picked,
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
