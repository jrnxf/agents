// The continue of a failed ticket attempt (retry from a workspace spec 4.2,
// 4.3): the new attempt keeps the trigger `ticket`, and its detail says that
// it goes on from a step of the failed attempt. These rules are pure.

import type { RunRecord } from "../db/runs"
import type { WorkspaceMemory } from "../db/workspaces"
import type { LimitName } from "./failure-cause"

/**
 * The class of the failure of the attempt that a continue goes on from. It
 * picks the first message of the fork (spec 4.3).
 */
export type ContinueCause = "memory" | "run_spend" | "platform" | "other"

/** The trigger detail of a continued ticket attempt. */
export type ContinueDetail = {
  repository: string
  issue: number
  from: "continue"
  /** The number of the failed run. */
  retryOfNumber: number
  /** The attempt of the failed run. */
  continuesAttempt: number
  /** The step that the new attempt starts at. */
  step: number
  /** The step numbers that the new run copied from the failed run. */
  reusedSteps: number[]
  cause: ContinueCause
}

function detailOf(run: Pick<RunRecord, "trigger">) {
  const { detail } = run.trigger
  return detail !== null && typeof detail === "object" && !Array.isArray(detail)
    ? detail
    : null
}

/** True for a continued ticket attempt. */
export function isContinue(run: Pick<RunRecord, "trigger">): boolean {
  return run.trigger.kind === "ticket" && detailOf(run)?.from === "continue"
}

/** The cause of the detail of a continue, or "other" for a wrong shape. */
export function causeOfContinue(
  run: Pick<RunRecord, "trigger">,
): ContinueCause {
  const cause = detailOf(run)?.cause
  return cause === "memory" || cause === "run_spend" || cause === "platform"
    ? cause
    : "other"
}

const memoryLimits: readonly LimitName[] = [
  "run_memory",
  "host_memory",
  "pool_memory",
]

/** The exit code that Podman gives for a process that a SIGKILL ended. */
const killedExit = /\bexited with code 137\b/

/**
 * The class of a failed run, from its typed cause and the memory record of
 * its workspace. A run from before the memory record (runs 17 and 19 of the
 * builder) has only "exited with code 137" from the SDK for a memory kill,
 * so a process failure with that exit counts too. Its text only picks the
 * class: the first message is a fixed sentence.
 */
export function continueCause(
  failed: Pick<RunRecord, "failureCause" | "failureKind" | "failureMessage">,
  memory: WorkspaceMemory | null,
): ContinueCause {
  const cause = failed.failureCause
  const held = cause?.limits.find((limit) => limit.held)?.limit
  if (
    (held !== undefined && memoryLimits.includes(held)) ||
    (memory?.kills ?? 0) > 0 ||
    (failed.failureKind === "process" &&
      killedExit.test(failed.failureMessage ?? ""))
  ) {
    return "memory"
  }
  if (held === "run_spend") return "run_spend"
  if (cause?.layer === "platform" && held === undefined) return "platform"
  return "other"
}

/**
 * The first message of a continued attempt (spec 4.3), or null for the
 * retry prompt of a fork.
 */
export function continuePrompt(cause: ContinueCause): string | null {
  switch (cause) {
    case "memory":
      return "The last attempt stopped: the sandbox ran out of memory, and the kernel killed a process. Files can be half-written. Check `git status` first. Run heavy checks one at a time."
    case "run_spend":
      return "The last attempt stopped at its spend limit. Go on from where it stopped. Do not repeat finished work."
    case "platform":
      return "The last attempt stopped because of a failure of the platform, not of your work. Go on from where it stopped."
    case "other":
      return null
  }
}
