// The seen mark (thread protocol spec 5.16): the `seq` of the last entry
// that the owner saw in a thread. It only grows. Each source stores it, and
// the runner and the hub keep it in step over the line with a `seen` frame.
// It is not an entry of the log (rule 1).
import { z } from "zod"

/**
 * The body of `PUT /v1/threads/:thread/seen`, and its answer: the mark,
 * a whole number from 0. The answer gives the mark that the source holds
 * after the write.
 */
export const seenBodySchema = z.looseObject({
  seq: z.number().int().nonnegative(),
})
export type SeenBody = z.infer<typeof seenBodySchema>

/**
 * The mark after a write of a device of this side: the larger of the mark
 * that the side holds and the mark that it got, with the new mark no higher
 * than the last entry that this side holds. It never lowers the mark that
 * the side holds, so a drop, a repeat or any order of the writes ends at
 * the same mark. The runner calls it for `PUT /seen` and for the owner's
 * own message. The hub calls it for a write of a client of the hub (the
 * phone), with the last `seq` of its copy.
 */
export function raiseSeen(
  held: number,
  wanted: number,
  lastSeq: number,
): number {
  return Math.max(held, Math.min(wanted, lastSeq), 0)
}

/**
 * The mark after a mark from the other side of the line: a `seen` frame, or
 * the `seenSeq` of an `index`. The other side limited it by its own log
 * already, so this side takes the larger mark with no limit. A hub copy can
 * lag the log of the runner, and a limit by the copy would cut a mark that
 * the owner saw on the Mac (spec 5.16).
 */
export function takeSeen(held: number, theirs: number): number {
  return Math.max(held, theirs, 0)
}
