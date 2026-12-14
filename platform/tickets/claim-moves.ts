// The moves of a ticket claim after `running` (ticket loop spec 5.3): at the
// end of its run, and at a tick that reads its pull request. These are pure
// rules. The writes are in ../db/tickets.ts and the dispatcher.

import type { PullChecks } from "./pull-checks"

/**
 * The branch of a ticket run (spec 5.3, criterion 80). A retry gets a new
 * attempt, so a branch of an earlier attempt never blocks it.
 */
export function ticketBranch(
  agentId: string,
  issueNumber: number,
  attempt: number,
): string {
  return `agent/${agentId}/issue-${issueNumber}-${attempt}`
}

/**
 * The repository and number of a pull request link on github.com, or null.
 * A page of the pull request (`/files`), a query or a fragment after its
 * number still names it. The repository is in lower case, as the claims
 * store it.
 */
export function parsePullRequestUrl(
  url: string,
): { repository: string; number: number } | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.port !== "" ||
    (parsed.hostname !== "github.com" && parsed.hostname !== "www.github.com")
  ) {
    return null
  }
  const match = /^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/.*)?$/.exec(
    parsed.pathname,
  )
  if (!match) return null
  const number = Number(match[3])
  if (!Number.isSafeInteger(number)) return null
  return { repository: `${match[1]}/${match[2]}`.toLowerCase(), number }
}

export type ClaimMove =
  | { state: "pr_open"; prUrl: string }
  | { state: "done" }
  | { state: "needs_human"; reason: string }

/**
 * Where a `running` claim goes when its run ends. A run that succeeded with
 * a pull request URL of the ticket's repository in `result.url` opens the
 * pull request. Any other end needs the owner: a failure, a cancel, or a
 * success with no URL ("cannot do"). The reason is the service's own
 * sentence: it never holds a failure message or a link from the model, as
 * either can carry output.
 */
export function claimMoveOnRunEnd(
  run: { state: "succeeded" | "failed" | "cancelled"; number: number },
  repository: string,
  resultUrl: string | null,
): ClaimMove {
  switch (run.state) {
    case "failed":
      return { state: "needs_human", reason: `Run ${run.number} failed.` }
    case "cancelled":
      return {
        state: "needs_human",
        reason: `Run ${run.number} was cancelled.`,
      }
    case "succeeded": {
      if (resultUrl === null) {
        return {
          state: "needs_human",
          reason: `Run ${run.number} ended with no pull request.`,
        }
      }
      const pr = parsePullRequestUrl(resultUrl)
      if (pr === null || pr.repository !== repository.toLowerCase()) {
        return {
          state: "needs_human",
          reason: `Run ${run.number} gave a link that is not a pull request of ${repository}.`,
        }
      }
      return {
        state: "pr_open",
        prUrl: `https://github.com/${repository}/pull/${pr.number}`,
      }
    }
  }
}

/** A pull request as the tick reads it (spec 5.2 step 1). */
export type PullRequestRead = {
  number: number
  state: "OPEN" | "CLOSED" | "MERGED"
  merged: boolean
  /** When it merged. Null when it did not. */
  mergedAt: Date | null
  /** When it closed, also by a merge. Null while it is open. */
  closedAt: Date | null
  headRefName: string
  /** The checks of the head commit and the merge state, for the home screen. */
  checks: PullChecks
}

/**
 * Where a `pr_open` claim goes at a tick, or null when it stays. A merge
 * moves it to `done`, and a close with no merge to `needs_human` (spec 5.3).
 * A pull request that is not from the branch of the claim's attempt is not
 * the work of the run, so its merge must not mark the ticket done.
 */
export function claimMoveOnPullRequest(
  claim: { issueNumber: number; attempt: number; prNumber: number },
  agentId: string,
  repository: string,
  pr: PullRequestRead | null,
): ClaimMove | null {
  const name = `#${claim.prNumber}`
  if (pr === null) {
    return {
      state: "needs_human",
      reason: `GitHub has no pull request ${name} in ${repository}.`,
    }
  }
  const branch = ticketBranch(agentId, claim.issueNumber, claim.attempt)
  if (pr.headRefName !== branch) {
    return {
      state: "needs_human",
      reason: `The pull request ${name} is not from ${branch}, the branch of this ticket.`,
    }
  }
  if (pr.merged) return { state: "done" }
  if (pr.state !== "OPEN") {
    return {
      state: "needs_human",
      reason: `The pull request ${name} closed with no merge.`,
    }
  }
  return null
}
