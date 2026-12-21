// The groups of the phone home list (thread screens spec 5.12, issue 09):
// "Needs you", "Working" and "Recent", in this order. Each thread is in one
// group only: the first group that holds it takes it. "Needs you" is the
// needs-you set of the shared core, so a snoozed thread leaves it until its
// snooze ends. The card of "Needs you" names its kind and its actions.
import { isVisible, type ListThread } from "./join"

import type { OwnerAction, OwnerLabel } from "../owner-label"

export type PhoneGroups = {
  /** The threads that need you, newest last entry first. */
  needsYou: ListThread[]
  /** The other threads in the state `running` or `waiting`. */
  working: ListThread[]
  /** The rest that are not archived or ended, newest last entry first. */
  recent: ListThread[]
}

/** The newest last entry first. A thread with no entry goes last. */
function byNewest(a: ListThread, b: ListThread): number {
  return (
    (b.summary.lastAt ?? Number.NEGATIVE_INFINITY) -
    (a.summary.lastAt ?? Number.NEGATIVE_INFINITY)
  )
}

/**
 * The three groups, from the threads of the joined list and the needs-you
 * set (`ThreadListSnapshot.threads` and `.needsYou`). An archived or ended
 * thread is in no group.
 */
export function phoneGroupsOf(
  threads: readonly ListThread[],
  needsYou: ReadonlySet<string>,
): PhoneGroups {
  const groups: PhoneGroups = { needsYou: [], working: [], recent: [] }
  for (const thread of threads.filter(isVisible).toSorted(byNewest)) {
    const { id, state } = thread.summary
    if (needsYou.has(id)) groups.needsYou.push(thread)
    else if (state === "running" || state === "waiting") {
      groups.working.push(thread)
    } else groups.recent.push(thread)
  }
  return groups
}

/** The kind of a card of "Needs you", as round 12 names it. */
export type PhoneCardKind =
  | "Approval"
  | "Question"
  | "Check failed"
  | "Failed"
  | "Waits"

/** The kind of the card of a thread that needs you, from its owner label. */
export function phoneCardKind(owner: OwnerLabel): PhoneCardKind {
  switch (owner.case) {
    case "approval":
      return "Approval"
    case "question":
      return "Question"
    case "failed-check":
    case "failed-check-unseen":
      return "Check failed"
    case "failed-unseen":
    case "failed":
      return "Failed"
    default:
      return "Waits"
  }
}

const OPEN: OwnerAction = {
  kind: "open",
  label: "Open",
  primary: false,
  command: null,
}

/**
 * The actions of a card (spec 5.12): "Approve" and "Open" for an approval,
 * one button for each choice of a question, "Ask to fix #33" and "Open" for
 * a failed check, "Retry" and "Open" for a failed run, and "Open" for a
 * thread that waits with no open card.
 */
export function phoneCardActions(owner: OwnerLabel): OwnerAction[] {
  if (owner.case === "question") return owner.actions
  const first = owner.actions.find(
    (action) => action.primary && action.kind !== "open",
  )
  const retry = owner.actions.find((action) => action.kind === "retry")
  const lead = first ?? retry
  return lead === undefined ? [OPEN] : [{ ...lead, primary: true }, OPEN]
}
