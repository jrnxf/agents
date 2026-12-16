// The bug: a push about a ticket list or a blocker card opens the top of Home,
// and the Tickets section is at the bottom. Each push names its target.

import { expect, test } from "bun:test"

import {
  blockerCardNotice,
  cardAnswerNotice,
  listAnswerNotice,
  ticketCardUrl,
  ticketListUrl,
} from "./notices"

import type { TicketCard, TicketList } from "../db/tickets"

const card = {
  id: "card-1",
  listId: "list-1",
  repository: "acme/shop",
  blocker: { repository: "acme/shop", number: 41 },
  closeReason: "not_planned",
  answer: "release",
} as unknown as TicketCard

const list = {
  id: "list-1",
  repository: "acme/shop",
  specIssue: 9,
  state: "approved",
  items: [],
} as unknown as TicketList

test("each ticket push opens its list or card on Home", () => {
  expect(ticketListUrl("list-1")).toBe("/tickets#ticket-list-list-1")
  expect(blockerCardNotice(card, 2).url).toBe(ticketCardUrl("card-1"))
  expect(cardAnswerNotice(card).url).toBe("/tickets#ticket-card-card-1")
  expect(listAnswerNotice(list).url).toBe("/tickets#ticket-list-list-1")
})
