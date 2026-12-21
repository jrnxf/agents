// The card that waits for the owner now (thread screens spec 5.4, issue 04):
// an approval with no answer yet, or a question. The owner label, the cards
// in the thread and the rows that answer a card in place all read this one
// view model. Pure: no React, no DOM, no clock.
import type {
  ApprovalEvent,
  ApprovalField,
  ApprovalOption,
  ApprovalPullRequest,
  ApprovalUpdateEvent,
  ChangeSummary,
  Entry,
} from "../protocol"

/** An approval that has no `approval.update` yet. */
export type OpenApprovalCard = {
  kind: "approval"
  /** The id of the approval, for `approval.answer`. */
  id: string
  /** The `seq` of the `approval` entry. */
  seq: number
  /** The turn of the approval, when its entry names one. */
  turn: string | null
  /** The platform name of the tool, as `pr.open`. */
  toolName: string
  question: string
  effect: string
  /** The answers of the approval. Absent: Approve and Deny. */
  options?: ApprovalOption[]
  /**
   * The fields of the card. A runner approval of a Claude tool has none.
   * Absent in a card that a source builds by hand.
   */
  fields?: ApprovalField[]
  /** The pull request of a `pr.open` card of the host. */
  pullRequest?: ApprovalPullRequest | null
  /** The size of the changes of the card. */
  changes?: ChangeSummary | null
}

/**
 * A question of the agent. The wire has the `question` event (protocol
 * question 7.6), but `ownerOf` does not read it yet: a source that has an
 * open question passes it to `ownerOf` as the open card.
 */
export type OpenQuestionCard = {
  kind: "question"
  id: string
  /** The question, in its short form ("Answer: now, or tonight?"). */
  question: string
  /** The choices that the agent gave, in their order. */
  choices: string[]
}

export type OpenCard = OpenApprovalCard | OpenQuestionCard

export function isApprovalEvent(event: {
  type: string
}): event is ApprovalEvent {
  return event.type === "approval"
}

export function isApprovalUpdateEvent(event: {
  type: string
}): event is ApprovalUpdateEvent {
  return event.type === "approval.update"
}

/**
 * The parts of an entry that the open card reads. A log `Entry` fits, and
 * so does an entry of the thread view (`ThreadEntry`), whose turn is null
 * between two turns.
 */
export type OpenCardEntry = Pick<Entry, "seq" | "event"> & {
  turn?: string | null
}

/**
 * The card that waits for the owner now, from the entries of a thread in
 * their order, or null. An `approval` with no `approval.update` of its id is
 * open, and the last such one wins. An update in any state closes the card,
 * `cancelled` too: the turn ended before the owner answered.
 */
export function openCardOf(
  entries: readonly OpenCardEntry[],
): OpenApprovalCard | null {
  const open = new Map<string, OpenApprovalCard>()
  for (const entry of entries) {
    const { event } = entry
    if (isApprovalEvent(event)) {
      open.delete(event.id)
      open.set(event.id, {
        kind: "approval",
        id: event.id,
        seq: entry.seq,
        turn: entry.turn ?? null,
        toolName: event.toolName,
        question: event.question,
        effect: event.effect,
        ...(event.options === undefined ? {} : { options: event.options }),
        // An older or a runner event can leave these out (rule 7).
        fields: Array.isArray(event.fields) ? event.fields : [],
        pullRequest: event.pullRequest ?? null,
        changes: event.changes ?? null,
      })
    } else if (isApprovalUpdateEvent(event)) {
      open.delete(event.id)
    }
  }
  let last: OpenApprovalCard | null = null
  for (const card of open.values()) last = card
  return last
}
