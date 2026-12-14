// The note of an answer to an approval. The composer has one field for a
// steer and for a note. Only text that the owner typed while the approval
// waited is a note. Text from before is a steer that is still half written.
import type { StreamStep } from "@jrnxf/agents/chat/client"

/** The draft at the time that the pending approval began. */
export type NoteBaseline = { key: string | null; draft: string }

/**
 * The first approval that waits for an answer, by its step. Null when none
 * waits. It counts from the approval.request, as the composer takes a note
 * from then on, and the stored approval of the same step keeps the key.
 */
export function pendingApprovalKey(
  steps: readonly StreamStep[],
): string | null {
  const step = steps.find(
    (s) =>
      s.approval?.state === "pending" ||
      (s.approvalRequested && s.status === "running"),
  )
  return step === undefined ? null : `step-${step.step}`
}

/** The baseline for the render. A new pending approval takes the draft as it is now. */
export function nextBaseline(
  baseline: NoteBaseline,
  key: string | null,
  draft: string,
): NoteBaseline {
  return baseline.key === key ? baseline : { key, draft }
}

/**
 * The note to send with an answer, or null when the draft did not change
 * since the approval began. The draft then stays as the steer.
 */
export function approvalNote(
  draft: string,
  baseline: NoteBaseline,
): string | null {
  if (draft === baseline.draft) return null
  const note = draft.trim()
  return note === "" ? null : note
}
