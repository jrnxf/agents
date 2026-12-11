// The bug: the dispatcher starts a ticket that must not run yet, or must not
// run at all (a blocker closed by hand, a title that changed after the owner
// approved it), or holds back an approved ticket that carries no label
// (ticket loop spec 5.2 step 2, 5.4, criteria 70 and 73). And the service
// proposes a list for a spec whose ready label another account added (spec
// 5.1.1). The answers are GraphQL fixtures, read by the real reader.

import { expect, test } from "bun:test"

import { fakeGraphQL, mergedCloser, type FakeIssue } from "./fake-github"
import { createGitHubTicketReader } from "./github"
import { readyLabelReason, ticketStatus, type TicketStatus } from "./ready"
import { ticketRevision } from "./revision"

import type { TicketItem } from "../db/tickets"

type Case = {
  name: string
  live: FakeIssue | null
  /** The blockers at approval. The default is the live ones. */
  pinned?: number[]
  released?: number[]
  status: TicketStatus["kind"]
}

const cases: Case[] = [
  // The bug of 2026-12-11: the owner approved a list whose tickets carried
  // no label, and nothing ran. The approval makes a ticket ready.
  { name: "a ticket with no label", live: { labels: [] }, status: "ready" },
  {
    name: "a blocker that a merge into the default branch closed",
    live: {
      blockedBy: [
        {
          number: 40,
          state: "CLOSED",
          stateReason: "COMPLETED",
          closer: mergedCloser,
        },
      ],
    },
    status: "ready",
  },
  {
    name: "an open blocker",
    live: { blockedBy: [{ number: 40, state: "OPEN" }] },
    status: "waiting",
  },
  {
    name: "a blocker closed by hand",
    live: {
      blockedBy: [
        {
          number: 40,
          state: "CLOSED",
          stateReason: "COMPLETED",
          closer: { __typename: "Commit" },
        },
      ],
    },
    status: "waiting",
  },
  {
    name: "a blocker closed as not planned by a merge",
    live: {
      blockedBy: [
        {
          number: 40,
          state: "CLOSED",
          stateReason: "NOT_PLANNED",
          closer: mergedCloser,
        },
      ],
    },
    status: "waiting",
  },
  {
    name: "a blocker closed by hand that the owner released",
    live: {
      blockedBy: [
        {
          number: 40,
          state: "CLOSED",
          stateReason: "COMPLETED",
          closer: { __typename: "Commit" },
        },
      ],
    },
    released: [40],
    status: "ready",
  },
  {
    name: "a released blocker that opened again",
    live: { blockedBy: [{ number: 40, state: "OPEN" }] },
    released: [40],
    status: "waiting",
  },
  { name: "a closed issue", live: { state: "CLOSED" }, status: "waiting" },
  { name: "sub-issues", live: { subIssues: 1 }, status: "waiting" },
  {
    name: "a title changed since approval",
    live: { title: "Ticket 2, and more" },
    status: "changed",
  },
  {
    name: "a body changed since approval",
    live: { body: "Do the thing, then another." },
    status: "changed",
  },
  {
    name: "a blocker added since approval",
    live: { blockedBy: [{ number: 40, state: "OPEN" }] },
    pinned: [],
    status: "changed",
  },
  {
    name: "a blocker that the App cannot read",
    live: { hidden: 1 },
    status: "changed",
  },
  { name: "an issue gone from GitHub", live: null, status: "changed" },
]

function pinnedItem(blockers: number[]): TicketItem {
  return {
    issueNumber: 2,
    position: 1,
    nodeId: "I_2",
    title: "Ticket 2",
    body: "Do the thing.",
    revision: ticketRevision("Ticket 2", "Do the thing."),
    blockedBy: blockers.map((number) => ({
      nodeId: `I_${number}`,
      repository: "acme/shop",
      number,
    })),
    cancelledAt: null,
    stoppedAt: null,
    stopReason: null,
    model: null,
    effort: null,
    modelPickId: null,
    pausedAt: null,
    waitReason: null,
    checkedAt: null,
  }
}

for (const testCase of cases) {
  test(`ticket status: ${testCase.name} is ${testCase.status}`, async () => {
    const reader = createGitHubTicketReader(
      fakeGraphQL(testCase.live ? { 2: testCase.live } : {}),
    )
    const issue = (await reader.readIssues("acme/shop", [2])).get(2) ?? null
    const pinned =
      testCase.pinned ??
      (testCase.live?.blockedBy ?? []).map((blocker) => blocker.number)
    const status = ticketStatus(pinnedItem(pinned), issue, {
      repository: "acme/shop",
      released: new Set((testCase.released ?? []).map((n) => `I_${n}`)),
    })
    expect(status.kind).toBe(testCase.status)
  })
}

// The agent of these specs reads the label `ready-for-ticket`.
const specCases: { name: string; live: FakeIssue; counts: boolean }[] = [
  {
    name: "the label of the agent from the owner",
    live: { labels: ["ready-for-ticket"] },
    counts: true,
  },
  {
    name: "the label of the agent in another case",
    live: { labels: ["Ready-For-Ticket"] },
    counts: true,
  },
  // During the switch, a spec that the owner labeled before still counts.
  { name: "the shared ready-for-agent label", live: {}, counts: true },
  {
    name: "the label of another agent",
    live: { labels: ["ready-for-builder"] },
    counts: false,
  },
  {
    name: "the label from another account",
    live: { labels: ["ready-for-ticket"], labeledBy: ["mallory"] },
    counts: false,
  },
  {
    name: "the label added again by another account after the owner",
    live: { labeledBy: ["owner", "mallory"] },
    counts: false,
  },
  {
    name: "the label from the owner in another case",
    live: { labeledBy: ["OWNER"] },
    counts: true,
  },
  { name: "no ready label", live: { labels: [] }, counts: false },
]

for (const testCase of specCases) {
  test(`spec label: ${testCase.name} ${testCase.counts ? "counts" : "does not count"}`, async () => {
    const reader = createGitHubTicketReader(fakeGraphQL({ 1: testCase.live }))
    const spec = (await reader.readShapes("acme/shop", [], [1])).issues.get(1)
    if (!spec) throw new Error("The fake gave no spec.")
    const reason = readyLabelReason(spec, {
      ownerLogin: "owner",
      label: "ready-for-ticket",
    })
    expect(reason === null).toBe(testCase.counts)
  })
}
