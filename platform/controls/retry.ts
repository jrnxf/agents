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
// leaves the copy. This module only checks that the copy can work
// (workspace-copy.ts). When it cannot, only the retry from the start can run,
// and that one makes a new workspace.
//
// A run of a chat (interactive session 5.2): the retry takes the lock of the
// chat and checks that the failed run is its tip, as a follow-up does, so a
// follow-up and a retry never work from the same run. A retry from the step
// copies the workspace, so its row must be there and name the repository of
// the agent, and it holds that workspace until its copy is done. It stays in
// the chat of the failed run. A retry from the start of a run that continues
// another is a new follow-up of that other run (follow-up.ts). A retry from
// the start of any other run starts a new chat.

import { chainTip, holdWorkspaceIn, lockWorkspaceIn } from "../db/chains"
import {
  getRun,
  getRunWithSteps,
  readEventsAfter,
  type RunFork,
  type RunRecord,
  type StepRecord,
  type StepWrite,
} from "../db/runs"
import { pickRunModel, RunModelError, type Effort } from "../define"
import { savedMapperState } from "../runs/approvals"
import {
  RunRejectedError,
  type Executor,
  type SubmitInput,
  type SubmitLock,
} from "../runs/executor"
import {
  ChatRefusedError,
  checkRepository,
  chatRepository,
  checkTip,
  checkTipIn,
  lockChainIn,
  notNewest,
  precheckFollowUp,
  submitFollowUp,
} from "./follow-up"
import {
  CopyCheckError,
  createCopyCheck,
  gigabytes,
  type CopyRefusal,
} from "./workspace-copy"

import type { Json, StoredEvent } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { Registry } from "../registry"
import type { Sandbox } from "../sandbox"

export { overDiskLimit } from "./workspace-copy"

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
    choice?: RetryChoice,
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

// A model that the agent does not allow: a 400 for a model of the body, a
// 409 for the model of the failed run.
function retryModelError(error: unknown): unknown {
  if (!(error instanceof RunModelError)) return error
  return new RetryError(
    error.reason === "not_allowed" ? "bad_request" : "conflict",
    error.message,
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

async function rejected(work: () => Promise<RunRecord>): Promise<RunRecord> {
  try {
    return await work()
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

function workspaceGone(): ChatRefusedError {
  return new ChatRefusedError(
    "workspace_gone",
    "The workspace of the run is gone, so its work cannot be copied. Retry it from the start, which makes a new workspace.",
  )
}

// The workspace that a follow-up continued is gone.
function sourceGone(): ChatRefusedError {
  return new ChatRefusedError(
    "workspace_gone",
    "The workspace that this follow-up continued is gone, as the follow-up made a step. Retry it from the failed step.",
  )
}

// The refusal of a copy in the words of a retry from the step.
function retryRefusal(refusal: CopyRefusal): Error {
  switch (refusal.reason) {
    case "gone":
      return workspaceGone()
    case "over_limit":
      return new RetryError(
        "conflict",
        `The workspace of the run holds ${gigabytes(refusal.bytes)}, over the disk limit of ${refusal.diskGb} GB, so a copy would fail at once. Retry it from the start, or raise workspace.limits.diskGb.`,
      )
    case "unavailable":
      return new RetryError(
        "unavailable",
        `The workspace of the failed run could not be checked: ${refusal.detail}`,
      )
  }
}

export function createRetrier(deps: RetrierDeps): Retrier {
  const { db, executor, registry } = deps
  const copyCheck = createCopyCheck(deps)

  // Throws when the workspace of a failed run cannot be copied for a retry
  // from its failed step. A run with no workspace passes.
  async function checkCopy(failed: RunRecord): Promise<void> {
    try {
      await copyCheck(failed)
    } catch (error) {
      if (error instanceof CopyCheckError) throw retryRefusal(error.refusal)
      throw error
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

  // The run passed the checks outside the lock. `chat` is the lock of the
  // chat and the checks in it, and what the new run takes of the chat.
  async function submit(
    failed: RunRecord,
    choice: { model: string | null; effort?: Effort },
    detail: RetryDetail,
    chat: SubmitLock & Pick<SubmitInput, "continues" | "chain">,
    fork?: RunFork,
  ): Promise<RunRecord> {
    const { continues, chain, ...lock } = chat
    const { model } = choice
    const effort = choice.effort ?? failed.effort ?? undefined
    const repository = await chatRepository(db, failed)
    return rejected(() =>
      executor.submit(
        {
          agentId: failed.agentId,
          trigger: { kind: "retry", detail: detail satisfies Json },
          input: failed.input,
          groupKey: failed.groupKey ?? undefined,
          ...(failed.issue === null ? {} : { issue: failed.issue }),
          ...(repository === null ? {} : { repository }),
          // The task still comes from that suggestion (M4 6.16).
          ...(failed.handoffFrom === null
            ? {}
            : { handoffFrom: failed.handoffFrom }),
          retryOf: failed.id,
          fork,
          ...(model === null ? {} : { model }),
          ...(effort === undefined ? {} : { effort }),
          continues,
          chain,
        },
        lock,
      ),
    )
  }

  // A retry from the start of a run that continues another (5.2): the same
  // message again, as a follow-up of that other run. Its checks are the
  // checks of a follow-up there.
  async function retryFollowUp(
    failed: RunRecord & { continues: string },
    choice: { model: string | null; effort?: Effort },
    detail: RetryDetail,
  ): Promise<RunRecord> {
    const source = await getRun(db, failed.continues)
    if (source === null) throw sourceGone()
    precheckFollowUp(source)
    const tip = await chainTip(db, source.chain)
    if (tip !== source.id && tip !== failed.id) throw notNewest()
    try {
      await copyCheck(source)
    } catch (error) {
      if (!(error instanceof CopyCheckError)) throw error
      const { refusal } = error
      switch (refusal.reason) {
        case "gone":
          throw sourceGone()
        case "over_limit":
          throw new RetryError(
            "conflict",
            `The workspace that this follow-up continued holds ${gigabytes(refusal.bytes)}, over the disk limit of ${refusal.diskGb} GB, so a copy would fail at once. Raise workspace.limits.diskGb.`,
          )
        case "unavailable":
          throw new RetryError(
            "unavailable",
            `The workspace that this follow-up continued could not be checked: ${refusal.detail}`,
          )
      }
    }
    const effort = choice.effort ?? failed.effort ?? undefined
    const repository = await chatRepository(db, source)
    try {
      return await rejected(() =>
        submitFollowUp(
          { executor, registry },
          { ...source, repository },
          {
            trigger: { kind: "retry", detail: detail satisfies Json },
            input: failed.input,
            retryOf: failed.id,
            ...(choice.model === null ? {} : { model: choice.model }),
            ...(effort === undefined ? {} : { effort }),
          },
        ),
      )
    } catch (error) {
      if (
        error instanceof ChatRefusedError &&
        error.code === "workspace_gone"
      ) {
        throw sourceGone()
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
          `Only a failed run can be retried. This run is ${failed.state}.`,
        )
      }
      // A ticket run has one claim, and the claim names one run (ticket
      // loop spec 5.3). A retry here would make a second run outside the
      // claim, so the ticket's own retry is the one way.
      if (failed.trigger.kind === "ticket") {
        throw new RetryError(
          "conflict",
          "This run is a ticket run. Retry it from its ticket, which checks the ticket and its pull requests first.",
        )
      }
      // Before the copy check, which can take seconds: a bad model gets
      // its own answer at once.
      const picked = { ...choice, model: modelOf(failed, choice) }
      if (from === "start") {
        const detail: RetryDetail = {
          from,
          retryOfNumber: failed.number,
          step: null,
          reusedSteps: [],
        }
        if (failed.continues !== null) {
          return retryFollowUp(
            { ...failed, continues: failed.continues },
            picked,
            detail,
          )
        }
        // A new chat: the failed run stays the tip of its own.
        return submit(failed, picked, detail, {
          async before(client) {
            await checkTipIn(client, await lockChainIn(client, failed))
          },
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
          "The run failed before a step it can go on from. Retry it from the start.",
        )
      }
      await checkTip(db, failed)
      await checkCopy(failed)
      const events = reusedEvents(
        await readEventsAfter(db, failed.id, 0),
        failedStep,
      )
      const rows = reusedStepRows(steps, failedStep)
      let held: string | null = null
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
          async before(client) {
            const current = await lockChainIn(client, failed)
            await checkTipIn(client, current)
            const row = await lockWorkspaceIn(client, current.id)
            if (row?.state === "removed") throw workspaceGone()
            checkRepository(
              registry,
              current,
              row,
              "Retry it from the start, which makes a new workspace.",
            )
            held = row === null ? null : current.id
          },
          // The copy of the workspace keeps it until the copy is done.
          async after(client, created) {
            if (held !== null) await holdWorkspaceIn(client, held, created.id)
          },
          continues: failed.continues ?? undefined,
          chain: failed.chain,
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
        },
      )
    },
  }
}
