// The pushes of the ticket loop after a claim (ticket loop spec 12): a ticket
// at `needs_human`, and a blocker card. The text holds the repository, the
// numbers and the service's own reason. It holds no model output.

import type { TicketCard, TicketClaim } from "../db/tickets"
import type { Notification } from "../notify/channel"

/**
 * The push of a ticket that moved to `needs_human` (criterion 82). `url` is
 * the page of its run.
 */
export function needsHumanNotice(
  claim: TicketClaim,
  url: string
): Notification {
  return {
    title: `Ticket #${claim.issueNumber} needs you`,
    body: `${claim.repository}, attempt ${claim.attempt}. ${claim.reason ?? ""}`.trim(),
    url,
  }
}

/**
 * The push of a new blocker card (spec 5.4). `count` is the dependents that
 * an answer can still move: not cancelled, not stopped, and with no claim.
 */
export function blockerCardNotice(
  card: TicketCard,
  count: number
): Notification {
  const dependents = count === 1 ? "1 dependent" : `${count} dependents`
  const how =
    card.closeReason === "not_planned"
      ? "as not planned"
      : card.closeReason === "duplicate"
        ? "as a duplicate"
        : "with no merged pull request"
  return {
    title: `Release ${dependents}, or cancel them?`,
    body: `${card.blocker.repository}#${card.blocker.number} closed ${how}. ${card.repository} waits on it.`,
    url: "/",
  }
}
