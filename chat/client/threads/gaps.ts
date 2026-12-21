// The fields of a summary that the wire does not give yet: the gaps of
// desktop shell spec 5.24. Each one is optional. A source that has one puts
// it on the summary, which is a loose object, and the band model and the
// needs-you set read it. When it is absent, they give the fallback of 5.24.
// The fixture summaries of the fake source fill them, so the screens draw
// each gap part in tests.
import type { ThreadSummary } from "../../protocol"
import type { CardAnswer, LastResult, LimitStop } from "../owner-label"

export type SummaryGaps = {
  /** The seen mark that the source holds: the last `seq` the owner saw. */
  seenSeq?: number
  /** The latest event of the thread as one line. Fallback: the title. */
  latestEvent?: string
  /** When the state began, in ms. Fallback: `lastAt`. */
  stateSince?: number
  /**
   * The last `result` of the thread, with the `run.cancel` of its turn.
   * `ownerOf` reads it for a cut turn that waits and a failed turn in the
   * state `idle`.
   */
  lastResult?: LastResult | null
  /** The last answer of the owner to a card in the turn of the last result. */
  lastCardAnswer?: CardAnswer | null
  /** The last `rate_limit.sample` with the status `rejected` of that turn. */
  limit?: LimitStop | null
  /**
   * The pull requests of the thread, merged ones too. The wire carries them
   * now (`threadSummarySchema`). The fake source still sets them here.
   */
  pullRequests?: ThreadSummary["pullRequests"]
  /** The files in the place that are not committed. Null: none. */
  uncommitted?: { files: number; added: number; removed: number } | null
  /** The commits that wait to be pushed. Null: none. */
  toPush?: { commits: number; branch: string } | null
  /**
   * The end of the snooze in ms, or null when the thread is not snoozed.
   * Only the host-thread source sets it, from the host API. A Mac thread
   * keeps its snooze in the local marks.
   */
  snoozedUntil?: number | null
}

/** A summary of the wire, with the gap fields that its source has. */
export type ThreadRow = ThreadSummary & SummaryGaps
