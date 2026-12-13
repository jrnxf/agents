// The rules of a chat that read one run (interactive session 5.1, 5.2).

import { savedMapperState } from "./approvals"
import { isContinue } from "./continue"

import type { RunFork, RunRecord } from "../db/runs"
import type { MapperState } from "../runtime/map-events"

type RunKind = Pick<RunRecord, "trigger" | "retryOf" | "continues">

/**
 * True for a retry from the failed step (spec 5.8), and for a continued
 * ticket attempt (retry from a workspace spec 4.2): a run that forks the
 * failed session from a step, on a copy of the failed workspace.
 */
export function isStepRetry(run: Pick<RunRecord, "trigger">): boolean {
  if (isContinue(run)) return true
  const detail = run.trigger.detail
  return (
    run.trigger.kind === "retry" &&
    detail !== null &&
    typeof detail === "object" &&
    !Array.isArray(detail) &&
    detail.from === "step"
  )
}

/**
 * True for a follow-up, and for a retry from the start of one: a run that
 * forks the session of the run that it continues, on a copy of its
 * workspace. Its checkpoint removes that workspace (5.2). A retry from the
 * step of a follow-up keeps its `continues`, and is not one.
 */
export function isFollowUpKind(run: RunKind): boolean {
  return run.continues !== null && !isStepRetry(run)
}

/**
 * The run whose workspace and session this run copies at its start, or null
 * for a run that starts with a new workspace.
 */
export function copySourceOf(run: RunKind): string | null {
  if (isStepRetry(run)) return run.retryOf
  if (isFollowUpKind(run)) return run.continues
  return null
}

/**
 * True when a person started the run and may read it (5.1): its trigger is
 * `manual` or `followup`, or it is a retry of such a run. A run of a schedule,
 * a webhook or a ticket is unattended.
 */
export async function isInteractive(
  run: RunKind,
  getRun: (id: string) => Promise<RunKind | null>,
): Promise<boolean> {
  let current: RunKind | null = run
  const seen = new Set<string>()
  while (current !== null) {
    // A follow-up, and a retry of one, goes on from a chat of a person.
    if (current.continues !== null) return true
    const { kind } = current.trigger
    if (kind === "manual" || kind === "followup") return true
    if (kind !== "retry" || current.retryOf === null) return false
    if (seen.has(current.retryOf)) return false
    seen.add(current.retryOf)
    current = await getRun(current.retryOf)
  }
  return false
}

/**
 * The stream state that a follow-up of `source` starts from (5.2): no events
 * and no steps of its own yet, and the cost baseline of that session.
 */
export function followUpMapperState(
  source: Pick<RunRecord, "mapperState">,
): MapperState {
  return {
    nextSeq: 1,
    nextStep: 1,
    costBaselineUsd: savedMapperState(source.mapperState)?.costBaselineUsd ?? 0,
    waitingTools: [],
  }
}

/**
 * The fork of a follow-up of `source`: the session of that run. Null when the
 * run has no session.
 */
export function followUpFork(
  source: Pick<RunRecord, "sessionId" | "mapperState">,
): RunFork | null {
  if (source.sessionId === null) return null
  return {
    sessionId: source.sessionId,
    mapperState: followUpMapperState(source),
    events: [],
    steps: [],
  }
}
