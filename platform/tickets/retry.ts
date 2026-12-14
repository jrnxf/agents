// The owner's retry and release of a ticket at `needs_human` (ticket loop
// spec 5.3). The dispatcher never starts a second run for a claimed ticket
// by itself: only these answers of the owner move a `needs_human` claim.

import { forkStepOf, stepFork } from "../controls/step-fork"
import { getRunWithSteps } from "../db/runs"
import {
  getTicketClaim,
  listTicketLists,
  releasedBlockers,
  releaseTicketClaim,
  retryTicketClaim,
  ticketRunAgents,
  type ClaimContinue,
  type RetryClaimResult,
  type TicketClaim,
} from "../db/tickets"
import { getWorkspace, type RunWorkspace } from "../db/workspaces"
import { pickRunModel, RunModelError, type Agent, type Effort } from "../define"
import { ticketAgentOf, type Registry } from "../registry"
import { continueCause } from "../runs/continue"
import { RunRejectedError, type Executor } from "../runs/executor"
import { ticketBranch } from "./claim-moves"
import { ticketStatus } from "./ready"

import type { Json } from "@jrnxf/agents/chat/protocol"

import type { Db } from "../db/pool"
import type { RunRecord, StepRecord } from "../db/runs"
import type { TicketRunInput } from "./dispatch"
import type { TicketReader } from "./github"

export type ClaimKey = {
  /** `owner/name`. Any case. */
  repository: string
  issueNumber: number
  /** The attempt that the owner saw on the claim. */
  attempt: number
}

/**
 * The model and the effort of a retry (model pick spec 7). With none, the
 * retry inherits the ones of the failed attempt. `maxUsd` is the spend cap
 * of the new run only (retry from a workspace spec 3.4). With none, the run
 * has the cap of the agent. `from` picks a fresh attempt (the default) or a
 * continue of the failed attempt on a copy of its workspace (retry from a
 * workspace spec 4.2).
 */
export type RetryPick = {
  model?: string
  effort?: Effort
  maxUsd?: number
  from?: RetryFrom
}

/**
 * The highest spend cap of a retry, as a multiple of the cap of the agent.
 * No data sets it: it only stops a typing error, such as 250 for 25 (retry
 * from a workspace spec 6).
 */
export const MAX_RETRY_CAP_FACTOR = 4

export type RetryFrom = "continue" | "fresh"

/**
 * Why a continue cannot run (spec 4.1). `not_failed`: the run of the claim
 * did not fail. `no_session`: it has no session or no saved stream state.
 * `workspace_gone`: its workspace is gone, or is of another repository.
 */
export type ContinueRefusal = "not_failed" | "no_session" | "workspace_gone"

/** The hint of each refusal of a continue: a fresh attempt still works. */
const continueRefusals: Record<ContinueRefusal, string> = {
  not_failed:
    "The last attempt did not fail, so it cannot continue. Retry it fresh.",
  no_session: "The last attempt has no session to go on from. Retry it fresh.",
  workspace_gone: "The workspace of the last attempt is gone. Retry it fresh.",
}

/**
 * Why a retry or a release did not apply. `not_found`: the ticket has no
 * claim. `moved`: the claim is not at `needs_human` with this attempt.
 * `refused`: a check of the retry failed. `busy`: the loop has a live run.
 * `bad_model`: the retry named a model that the agent does not allow.
 * `bad_cap`: the spend cap of the retry is out of its bounds.
 */
export type ClaimAnswerOutcome<T> =
  | ({ applied: true; claim: TicketClaim } & T)
  | {
      applied: false
      reason:
        | "not_found"
        | "moved"
        | "refused"
        | "busy"
        | "bad_model"
        | "bad_cap"
      /** One sentence for the owner. */
      message: string
      claim?: TicketClaim
      /** Why a continue cannot run. A fresh retry can. */
      code?: ContinueRefusal
    }

/** A GitHub read of a retry failed. The route gives it as a 502. */
export class RetryReadError extends Error {
  constructor(repository: string, cause: unknown) {
    super(
      `The service could not check ${repository} on GitHub: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    )
    this.name = "RetryReadError"
  }
}

export type RetryDeps = {
  db: Db
  registry: Pick<Registry, "agents">
  reader: TicketReader
  executor: Pick<Executor, "submitWith">
}

function moved(claim: TicketClaim, attempt: number): string {
  return claim.state === "needs_human"
    ? `The claim is at attempt ${claim.attempt}, not ${attempt}. Read it again.`
    : `The claim is ${claim.state}, so it takes no retry or release.`
}

function refused(
  message: string,
  claim: TicketClaim,
): ClaimAnswerOutcome<never> {
  return { applied: false, reason: "refused", message, claim }
}

function refusedContinue(
  code: ContinueRefusal,
  claim: TicketClaim,
): ClaimAnswerOutcome<never> {
  return {
    applied: false,
    reason: "refused",
    code,
    message: continueRefusals[code],
    claim,
  }
}

/**
 * True when a continue can copy this workspace row. A row that is not
 * removed can be copied: the end of a run notifies before it keeps the row,
 * so a fast retry can see it `live`. A row whose own copy never finished
 * holds no work. `repository` is in lower case.
 */
export function workspaceHoldsWork(
  workspace: RunWorkspace | null,
  repository: string,
): workspace is RunWorkspace {
  return (
    workspace !== null &&
    workspace.state !== "removed" &&
    !workspace.copyPending &&
    workspace.repository?.toLowerCase() === repository
  )
}

/**
 * Why a continue of this run cannot run, from its row and its workspace row
 * alone, or null. The retry itself also checks the saved stream state of the
 * session, so this one can say yes where the retry says `no_session`. The
 * card reads it for its main button (spec 5).
 */
export function continueRefusalOf(
  run: Pick<RunRecord, "state" | "sessionId">,
  workspace: RunWorkspace | null,
  repository: string,
): ContinueRefusal | null {
  if (run.state !== "failed") return "not_failed"
  if (run.sessionId === null) return "no_session"
  if (!workspaceHoldsWork(workspace, repository.toLowerCase())) {
    return "workspace_gone"
  }
  return null
}

/**
 * The continue of the failed run of a claim (retry from a workspace spec
 * 4.2): its fork from the failed step, or after its last stored step when it
 * failed with none (a failure of the platform), and the detail of the new
 * attempt. It checks the run and its workspace with no lock.
 */
async function continueOf(
  db: Db,
  claim: TicketClaim,
  last: { run: RunRecord; steps: StepRecord[] } | null,
  repository: string,
): Promise<
  { ok: true; continued: ClaimContinue } | { ok: false; code: ContinueRefusal }
> {
  if (last === null || last.run.state !== "failed") {
    return { ok: false, code: "not_failed" }
  }
  const { run: failed, steps } = last
  const step = forkStepOf(failed, steps, true)
  const forked = step === null ? null : await stepFork(db, failed, steps, step)
  if (forked === null) return { ok: false, code: "no_session" }
  const workspace = await getWorkspace(db, failed.id)
  if (!workspaceHoldsWork(workspace, repository)) {
    return { ok: false, code: "workspace_gone" }
  }
  return {
    ok: true,
    continued: {
      retryOf: failed.id,
      chain: failed.chain,
      fork: forked.fork,
      detail: {
        repository,
        issue: claim.issueNumber,
        from: "continue",
        retryOfNumber: failed.number,
        continuesAttempt: claim.attempt,
        step: forked.step,
        reusedSteps: forked.reusedSteps,
        cause: continueCause(failed, workspace.memory),
      },
    },
  }
}

/**
 * The retry of spec 5.3: the checks of the dispatcher with no label check,
 * then no open pull request from a branch of the ticket, then the new run
 * with the next attempt under the lock of the loop. It throws a
 * RetryReadError when GitHub fails, and throws when the database fails.
 */
export async function retryTicket(
  deps: RetryDeps,
  key: ClaimKey,
  pick: RetryPick = {},
): Promise<ClaimAnswerOutcome<{ run: RunRecord }>> {
  const repository = key.repository.toLowerCase()
  const claim = await getTicketClaim(deps.db, repository, key.issueNumber)
  if (claim === null) {
    return {
      applied: false,
      reason: "not_found",
      message: `${repository}#${key.issueNumber} has no claim.`,
    }
  }
  if (claim.state !== "needs_human" || claim.attempt !== key.attempt) {
    return {
      applied: false,
      reason: "moved",
      message: moved(claim, key.attempt),
      claim,
    }
  }

  // The ticket runs from an approved list that holds it now, with the text
  // that the owner approved there. A repository has one approved list for
  // each spec: the list of the claim comes first, then the newest approval.
  const holding = (await listTicketLists(deps.db, { state: "approved" }))
    .filter(
      (each) =>
        each.repository === repository &&
        each.items.some((i) => i.issueNumber === key.issueNumber),
    )
    .toSorted(
      (a, b) =>
        Number(b.id === claim.listId) - Number(a.id === claim.listId) ||
        (b.answeredAt?.getTime() ?? 0) - (a.answeredAt?.getTime() ?? 0),
    )
  const list = holding[0]
  const item = list?.items.find((each) => each.issueNumber === key.issueNumber)
  if (list === undefined || item === undefined) {
    return refused(
      `No approved list of ${repository} holds #${key.issueNumber}. Approve a list with it first.`,
      claim,
    )
  }
  if (item.cancelledAt !== null) {
    return refused(
      `The owner cancelled #${key.issueNumber} in its list.`,
      claim,
    )
  }
  if (item.stoppedAt !== null) {
    return refused(
      `#${key.issueNumber} stopped in its list: ${item.stopReason ?? "it changed since approval."}`,
      claim,
    )
  }
  const found = ticketAgentOf(deps.registry, repository)
  if (found === undefined) {
    return refused(
      `No agent has a tickets trigger that names ${repository} now.`,
      claim,
    )
  }

  // The model of the next attempt: the owner's pick, else the one of the
  // failed attempt (model pick spec 7).
  const last = await getRunWithSteps(deps.db, claim.runId)
  const failed = last?.run ?? null
  let model: string | null
  try {
    model = pickRunModel(found.agent, pick.model, failed?.model ?? null)
  } catch (error) {
    if (!(error instanceof RunModelError)) throw error
    return {
      applied: false,
      reason: "bad_model",
      message: error.message,
      claim,
    }
  }
  const effort = pick.effort ?? failed?.effort ?? undefined
  const badCap = retryCapError(found.agent, pick.maxUsd)
  if (badCap !== null) {
    return { applied: false, reason: "bad_cap", message: badCap, claim }
  }

  // Step 1: the checks of the dispatcher. A pause holds only before the
  // claim, so a retry does not check it.
  let issue
  try {
    issue = (await deps.reader.readIssues(repository, [key.issueNumber])).get(
      key.issueNumber,
    )
  } catch (error) {
    throw new RetryReadError(repository, error)
  }
  const released = await releasedBlockers(deps.db, [list.id])
  const status = ticketStatus(item, issue ?? null, {
    repository,
    released: released.get(list.id) ?? new Set<string>(),
  })
  if (status.kind !== "ready") return refused(status.reason, claim)

  // Step 2: an open pull request from a branch of any attempt of the ticket,
  // of any agent that ran it, refuses the retry.
  const agents = new Set([
    ...(await ticketRunAgents(deps.db, repository, key.issueNumber)),
    found.agent.id,
  ])
  const branches = [...agents].flatMap((agentId) =>
    Array.from({ length: claim.attempt }, (_, index) =>
      ticketBranch(agentId, key.issueNumber, index + 1),
    ),
  )
  let open
  try {
    open = await deps.reader.openPullRequests(repository, branches)
  } catch (error) {
    throw new RetryReadError(repository, error)
  }
  const first = open[0]
  if (first !== undefined) {
    return refused(
      `The pull request ${first.url} from ${first.headRefName} is open. Merge or close it first.`,
      claim,
    )
  }

  // A continue goes on from the failed attempt (retry from a workspace spec
  // 4.2). The transaction checks its workspace again under the lock.
  let continued: ClaimContinue | undefined
  if (pick.from === "continue") {
    const checked = await continueOf(deps.db, claim, last, repository)
    if (!checked.ok) return refusedContinue(checked.code, claim)
    continued = checked.continued
  }

  // Step 3: the next attempt and its run, in one transaction.
  const input: TicketRunInput = {
    issue: {
      repository,
      number: item.issueNumber,
      title: item.title,
      body: item.body,
    },
    attempt: claim.attempt + 1,
  }
  const outcome: { result?: RetryClaimResult } = {}
  try {
    await deps.executor.submitWith(
      {
        agentId: found.agent.id,
        input: input as Json,
        repository,
        ...(model !== null && { model }),
        ...(effort !== undefined && { effort }),
        ...(pick.maxUsd !== undefined && { maxUsd: pick.maxUsd }),
        ...(continued !== undefined && { fork: continued.fork }),
      },
      async (run) => {
        outcome.result = await retryTicketClaim(deps.db, {
          repository,
          issueNumber: key.issueNumber,
          attempt: key.attempt,
          listId: list.id,
          run,
          ...(continued !== undefined && { continued }),
        })
        return outcome.result.retried ? outcome.result.run : null
      },
    )
  } catch (error) {
    if (!(error instanceof RunRejectedError)) throw error
    return refused(
      `The agent ${found.agent.id} cannot run: ${error.message}`,
      claim,
    )
  }
  const result = outcome.result
  if (result === undefined) {
    throw new Error("The executor stored no retry and gave no reason.")
  }
  if (result.retried) {
    return { applied: true, claim: result.claim, run: result.run }
  }
  const now = result.claim ?? claim
  switch (result.reason) {
    case "not_found":
    case "moved":
      return {
        applied: false,
        reason: result.reason === "not_found" ? "not_found" : "moved",
        message: moved(now, key.attempt),
        claim: now,
      }
    case "not_listed":
      return refused(
        `The list of #${key.issueNumber} changed during the retry. Try again.`,
        now,
      )
    case "workspace_gone":
      return refusedContinue("workspace_gone", now)
    case "busy":
      return {
        applied: false,
        reason: "busy",
        message:
          "The loop has a live run, and it runs one ticket at a time. Retry when it ends.",
        claim: now,
      }
  }
}

/**
 * The owner's release of a ticket at `needs_human`: the loop lets go of it
 * for good, and its list counts it as ended.
 */
export async function releaseTicket(
  db: Db,
  key: ClaimKey,
): Promise<ClaimAnswerOutcome<object>> {
  const repository = key.repository.toLowerCase()
  const result = await releaseTicketClaim(db, {
    repository,
    issueNumber: key.issueNumber,
    attempt: key.attempt,
  })
  if (result.released) return { applied: true, claim: result.claim }
  if (result.reason === "not_found" || result.claim === undefined) {
    return {
      applied: false,
      reason: "not_found",
      message: `${repository}#${key.issueNumber} has no claim.`,
    }
  }
  return {
    applied: false,
    reason: "moved",
    message: moved(result.claim, key.attempt),
    claim: result.claim,
  }
}

/**
 * Why the spend cap of a retry is out of its bounds, or null. The cap is at
 * least the cap of the agent and at most MAX_RETRY_CAP_FACTOR times it.
 */
function retryCapError(
  agent: Pick<Agent, "id" | "limits">,
  maxUsd: number | undefined,
): string | null {
  if (maxUsd === undefined) return null
  const agentUsd = agent.limits.maxUsd
  if (agentUsd === undefined) {
    return `The agent ${agent.id} has no spend cap, so a retry cannot set one.`
  }
  const highest = agentUsd * MAX_RETRY_CAP_FACTOR
  if (maxUsd < agentUsd || maxUsd > highest) {
    return `The spend cap of the retry must be from ${agentUsd} to ${highest} USD (the cap of ${agent.id} is ${agentUsd} USD), not ${maxUsd}.`
  }
  return null
}
