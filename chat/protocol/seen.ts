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
 * The mark after a write: the larger of the mark that a side holds and the
 * mark that it got, with the new mark no higher than the last entry of the
 * log. It never lowers the mark that the side holds, so a drop, a repeat or
 * any order of the writes ends at the same mark. The runner, the hub and
 * the contract test of the line each call it.
 */
export function raiseSeen(
  held: number,
  wanted: number,
  lastSeq: number,
): number {
  return Math.max(held, Math.min(wanted, lastSeq), 0)
}
