// The pushes of the ticket loop (ticket loop spec 7): a ticket at
// `needs_human`, a blocker card, and each answer of a list or a card. The text holds the repository, the
// numbers and the service's own reason. It holds no model output.

import type { TicketCard, TicketClaim, TicketList } from "../db/tickets"
import type { Notification } from "../notify/channel"

/**
 * The Tickets screen links of the ticket pushes. The hash names an element of
 * the ticket graph, and the screen scrolls to it and marks it. A link to a
 * list or a card that is gone opens the screen as usual. The web app holds
 * the same two prefixes (`web/src/components/tickets-card.tsx`), and sends a
 * link of an older push (`/#ticket-…`) to the Tickets screen too.
 */
export const ticketListUrl = (listId: string) =>
  `/tickets#ticket-list-${listId}`
export const ticketCardUrl = (cardId: string) =>
  `/tickets#ticket-card-${cardId}`

/**
 * The push of a ticket that moved to `needs_human` (criterion 82). `url` is
 * the page of its run.
 */
export function needsHumanNotice(
  claim: TicketClaim,
  url: string,
): Notification {
  return {
    title: `Ticket #${claim.issueNumber} needs you`,
    body: `${claim.repository}, attempt ${claim.attempt}. ${claim.reason ?? ""}`.trim(),
    url,
  }
}

/**
 * The push of a new blocker card (spec 5.4). `count` is the dependents that
 * an answer can still move, directly or through other tickets: not
 * cancelled, not stopped, and with no claim.
 */
export function blockerCardNotice(
  card: TicketCard,
  count: number,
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
    url: ticketCardUrl(card.id),
  }
}

/**
 * The push of an answered list (spec 14). The owner learns of each answer,
 * also of one that came with the ticket API token.
 */
export function listAnswerNotice(list: TicketList): Notification {
  // An approval of some tickets cancels the others in the same write.
  const count = list.items.filter((item) => item.cancelledAt === null).length
  const tickets = count === 1 ? "1 ticket" : `${count} tickets`
  const verb = list.state === "approved" ? "Approved" : "Denied"
  return {
    title: `${verb}: ${tickets} for ${list.repository}`,
    body: `Spec issue #${list.specIssue}.`,
    url: ticketListUrl(list.id),
  }
}

/**
 * The push of an answered blocker card (spec 14). It states the answer only: a
 * cancel leaves a dependent that has a claim, so it can cancel none.
 */
export function cardAnswerNotice(card: TicketCard): Notification {
  return {
    title: `Blocker #${card.blocker.number}: answered ${card.answer}`,
    body: `${card.repository} waited on ${card.blocker.repository}#${card.blocker.number}.`,
    url: ticketCardUrl(card.id),
  }
}
