// The parts of an entry frame of a thread stream (protocol 5.4) that each
// reader of the stream takes the same way: the log of a thread page and the
// tail stream of a row.
import type { Cursor } from "../protocol"

/** The seq of an entry frame: its own field, else the seq of its cursor. */
export function seqOf(
  event: Record<string, unknown>,
  cursor: Cursor | null,
): number | null {
  const own = event.seq
  if (typeof own === "number" && Number.isFinite(own)) return own
  if (cursor === null) return null
  const cut = cursor.lastIndexOf(":")
  const seq = Number(cursor.slice(cut + 1))
  return Number.isInteger(seq) && seq > 0 ? seq : null
}

/** The turn of an entry frame, or null for an entry between two turns. */
export function turnOf(event: Record<string, unknown>): string | null {
  for (const value of [event.turnId, event.turn]) {
    if (typeof value === "string" && value !== "") return value
  }
  return null
}
