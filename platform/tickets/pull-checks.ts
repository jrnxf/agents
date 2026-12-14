// The check state of the pull request of a ticket, in the words of the home
// screen: the color of its pull request mark. The dispatcher reads the parts
// in the query of each tick (statusCheckRollup on the head commit, and
// mergeable) and stores the state on the claim.

/** The rollup state of the checks of a commit, as GitHub names it. */
export type RollupState =
  | "EXPECTED"
  | "ERROR"
  | "FAILURE"
  | "PENDING"
  | "SUCCESS"

/** Whether GitHub can merge the pull request. UNKNOWN until it has checked. */
export type MergeableState = "MERGEABLE" | "CONFLICTING" | "UNKNOWN"

/**
 * `running`: a check runs or waits. `failed`: a check failed. `conflict`: the
 * pull request conflicts with its base. `ready`: every check passed and GitHub
 * can merge it. `unknown`: GitHub has not checked the merge yet.
 */
export type PullChecks = "running" | "failed" | "conflict" | "ready" | "unknown"

export const pullChecksStates: readonly PullChecks[] = [
  "running",
  "failed",
  "conflict",
  "ready",
  "unknown",
]

export function isPullChecks(value: unknown): value is PullChecks {
  return pullChecksStates.includes(value as PullChecks)
}

/**
 * The check state from the rollup of the head commit and the merge state. A
 * failed check comes first: it needs a new push, and so does a conflict. A
 * commit with no check has no rollup, so its merge state alone decides.
 */
export function pullChecks(
  rollup: RollupState | null,
  mergeable: MergeableState,
): PullChecks {
  if (rollup === "FAILURE" || rollup === "ERROR") return "failed"
  if (mergeable === "CONFLICTING") return "conflict"
  if (rollup === "PENDING" || rollup === "EXPECTED") return "running"
  return mergeable === "MERGEABLE" ? "ready" : "unknown"
}
