// The rule of a failed turn (thread screens spec 5.8), shared by the runner,
// which sets the state `failed` with it, and the owner label, which derives
// that state from the last `result` for a source that does not set it.

import type { ResultEvent } from "./events"

/**
 * The subtypes of a turn that a restart of the runner cut, and that did not
 * fail: it waits for the owner, the next turn continues it, or the owner
 * stopped it (thread screens spec 5.9).
 */
const CUT_TURN_NOT_FAILED: ReadonlySet<string> = new Set([
  "runner_restart_approval",
  "runner_restart_limit",
  "runner_restart_setting",
  "runner_restart_resume",
  "runner_restart_cancel",
])

/** How the last turn of a thread ended: its `result` and the facts of its turn. */
export type TurnEndFacts = {
  status: ResultEvent["status"]
  subtype: string
  /** The turn has a `run.cancel`: the owner stopped it, or "Send now" cut it. */
  cancelled: boolean
  /** The last answer of the owner to a card of the turn is a deny. */
  denied: boolean
  /** A `rate_limit.sample` with the status `rejected` came in the turn before its `result`. */
  limited: boolean
}

/**
 * Whether a turn failed: its `result` has the status `error`, and the owner
 * did not stop it, did not deny its card, no limit stopped it, and no cut
 * turn that did not fail ended it.
 */
export function turnFailed(end: TurnEndFacts): boolean {
  return (
    end.status === "error" &&
    !CUT_TURN_NOT_FAILED.has(end.subtype) &&
    !end.cancelled &&
    !end.denied &&
    !end.limited
  )
}
