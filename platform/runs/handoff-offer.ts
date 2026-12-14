// The state of the handoff offer of a passed run (findings spec 5.9). An
// offer is open until a run takes it, the owner dismisses it, or it gets old.
// Home lists the open ones under "Waiting for you".

/** An offer older than this leaves Home (findings spec 5.10). */
export const HANDOFF_OFFER_DAYS = 7
export const HANDOFF_OFFER_MS = HANDOFF_OFFER_DAYS * 24 * 60 * 60 * 1000

export type HandoffOfferState = "open" | "taken" | "dismissed" | "old"

/**
 * A taken offer stays taken, as a run names it. A dismiss comes before the
 * age, so the owner's word wins over the clock. The age counts from the end
 * of the run, which is when the offer showed.
 */
export function handoffOfferState(
  run: {
    endedAt: Date | null
    createdAt: Date
    handoffDismissedAt: Date | null
  },
  taken: boolean,
  nowMs: number,
): HandoffOfferState {
  if (taken) return "taken"
  if (run.handoffDismissedAt !== null) return "dismissed"
  const offeredAt = (run.endedAt ?? run.createdAt).getTime()
  return nowMs - offeredAt > HANDOFF_OFFER_MS ? "old" : "open"
}
