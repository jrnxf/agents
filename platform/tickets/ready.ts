// The ready rule of the dispatcher (ticket loop spec 5.2 step 2, 5.4). It
// compares one pinned ticket of an approved list with its live read from
// GitHub. It makes no read and no write: the dispatcher does both.

import {
  closedByMerge,
  labelEventPage,
  legacyReadyLabel,
  type BlockerRead,
  type IssueRead,
} from "./github"
import { ticketRevision } from "./revision"

import type { TicketItem } from "../db/tickets"

/**
 * What the dispatcher does with a ticket at this tick.
 *
 * - `ready`: it can be claimed.
 * - `waiting`: not now, and maybe at a later tick (a blocker, the label).
 * - `changed`: it differs from the approved form. It stops for good in this
 *   list, and runs again only from a new list (spec 5.1).
 */
export type TicketStatus =
  | { kind: "ready" }
  | { kind: "waiting"; reason: string }
  | { kind: "changed"; reason: string }

export type ReadyContext = {
  /** `owner/name`, in lower case, as the list stores it. */
  repository: string
  /** The login whose add of the ready label counts (`GITHUB_OWNER_LOGIN`). */
  ownerLogin: string
  /**
   * The ready label of the ticket agent of the repository, as its tickets
   * trigger names it. Null when no agent has a tickets trigger for it.
   */
  label: string | null
  /** The blockers that the owner released on a blocker card of this list. */
  released: ReadonlySet<string>
  /**
   * A retry of the owner skips the label check, as the owner's click is the
   * newer signal (spec 5.3 retry step 1).
   */
  skipLabel?: boolean
}

function blockerName(blocker: BlockerRead, repository: string): string {
  return blocker.repository.toLowerCase() === repository
    ? `#${blocker.number}`
    : `${blocker.repository}#${blocker.number}`
}

// A blocker is done when a merged pull request into the default branch
// closed it as completed, or when it is closed and the owner released it on
// its card (spec 5.4). A blocker that opens again is not done, also after a
// release.
function blockerDone(blocker: BlockerRead, released: ReadonlySet<string>) {
  if (blocker.state !== "CLOSED") return false
  return closedByMerge(blocker) || released.has(blocker.nodeId)
}

function sameBlockers(item: TicketItem, issue: IssueRead): boolean {
  if (issue.hiddenBlockers > 0) return false
  const pinned = new Set(item.blockedBy.map((blocker) => blocker.nodeId))
  const live = new Set(issue.blockedBy.map((blocker) => blocker.nodeId))
  return pinned.size === live.size && [...pinned].every((id) => live.has(id))
}

/**
 * The status of a pinned ticket that has no claim and is not cancelled or
 * stopped. `issue` is its live read: null when GitHub has no such issue.
 */
export function ticketStatus(
  item: TicketItem,
  issue: IssueRead | null,
  context: ReadyContext,
): TicketStatus {
  if (issue === null || issue.nodeId !== item.nodeId) {
    return {
      kind: "changed",
      reason: "The issue is gone from GitHub, or the App cannot read it.",
    }
  }
  if (ticketRevision(issue.title, issue.body) !== item.revision) {
    return {
      kind: "changed",
      reason: "The title or the body changed since approval.",
    }
  }
  if (!sameBlockers(item, issue)) {
    return {
      kind: "changed",
      reason: "The blockers changed since approval.",
    }
  }
  if (issue.state !== "OPEN") {
    return { kind: "waiting", reason: "The issue is closed." }
  }
  if (issue.subIssues > 0) {
    return {
      kind: "waiting",
      reason:
        "The issue has sub-issues, and an issue with sub-issues never runs.",
    }
  }
  const label = context.skipLabel ? null : readyLabelReason(issue, context)
  if (label !== null) return { kind: "waiting", reason: label }
  const open = issue.blockedBy.filter(
    (blocker) => !blockerDone(blocker, context.released),
  )
  if (open.length > 0) {
    const names = open.map((blocker) =>
      blockerName(blocker, context.repository),
    )
    return {
      kind: "waiting",
      reason: `It waits on ${names.join(", ")}.`,
    }
  }
  return { kind: "ready" }
}

/**
 * The labels that make a ticket ready, in lower case: the label of the
 * agent, then the shared label of before the switch.
 */
export function readyLabels(label: string | null): string[] {
  const names = label === null ? [] : [label.toLowerCase()]
  return [...new Set([...names, legacyReadyLabel])]
}

/**
 * Why the ready label does not count on the issue, or null when it does: a
 * ready label is on the issue, and its last add is from the owner. Each
 * ready label counts on its own: one add from the owner is enough. A spec
 * takes the same rule (spec 5.1.1).
 */
export function readyLabelReason(
  issue: Pick<IssueRead, "labels" | "labeledBy">,
  context: Pick<ReadyContext, "label" | "ownerLogin">,
): string | null {
  const labels = readyLabels(context.label)
  // GitHub label names do not depend on case.
  const carried = new Set(issue.labels.map((label) => label.toLowerCase()))
  const [first] = labels.filter((label) => carried.has(label))
  if (first === undefined) {
    return `The issue has no ${labels[0] ?? legacyReadyLabel} label.`
  }
  const owner = context.ownerLogin.toLowerCase()
  const fromOwner = labels.some(
    (label) =>
      carried.has(label) && issue.labeledBy.get(label)?.toLowerCase() === owner,
  )
  if (fromOwner) return null
  if ((issue.labeledBy.get(first) ?? null) === null) {
    return `The add of the ${first} label is older than the last ${labelEventPage} label changes. Remove the label and add it again.`
  }
  return `The ${first} label is not from ${context.ownerLogin}.`
}
