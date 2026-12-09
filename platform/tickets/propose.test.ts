// The bug: a list that names an issue with sub-issues, the spec issue, or a
// blocker that is not done and not in the list is stored, so the owner can
// approve a ticket that must never run (ticket loop spec 5.1 step 3,
// criterion 71). The answers are GraphQL fixtures, read by the real reader.

import { expect, test } from "bun:test"

import { tickets } from "../define/triggers"
import { fakeGraphQL, mergedCloser, type FakeIssue } from "./fake-github"
import { createGitHubTicketReader } from "./github"
import { proposeTicketList } from "./propose"

import type { Db } from "../db/pool"
import type { Agent } from "../define"

const github: Record<number, FakeIssue> = {
  1: {}, // the spec issue
  2: {},
  3: { subIssues: 2 },
  4: { state: "CLOSED" },
  5: { blockedBy: [{ number: 40, state: "OPEN" }] },
  6: { blockedBy: [{ number: 2, state: "OPEN" }] },
  7: {
    blockedBy: [
      {
        number: 41,
        state: "CLOSED",
        stateReason: "COMPLETED",
        closer: mergedCloser,
      },
    ],
  },
  8: {
    blockedBy: [
      {
        number: 42,
        state: "CLOSED",
        stateReason: "COMPLETED",
        closer: { __typename: "Commit" },
      },
    ],
  },
  9: {
    blockedBy: [
      {
        number: 43,
        state: "CLOSED",
        stateReason: "NOT_PLANNED",
        closer: mergedCloser,
      },
    ],
  },
  10: {
    blockedBy: [
      {
        number: 44,
        state: "CLOSED",
        stateReason: "COMPLETED",
        closer: { __typename: "PullRequest", merged: true, base: "release" },
      },
    ],
  },
  11: { hidden: 1 },
  12: {
    blockedBy: [{ number: 2, state: "OPEN", repository: "acme/other" }],
  },
  14: { forbidden: 1 },
  15: { blockedBy: [{ number: 16, state: "OPEN" }] },
  16: { blockedBy: [{ number: 15, state: "OPEN" }] },
}

const agent = {
  id: "coder",
  triggers: [
    tickets({ label: "ready-for-builder", repositories: ["Acme/Shop"] }),
  ],
} as unknown as Agent

// A refused list never reaches the database.
const db = {} as Db

function propose(repository: string, issues: number[]) {
  return proposeTicketList(
    {
      db,
      registry: { agents: () => [agent] },
      reader: createGitHubTicketReader(fakeGraphQL(github)),
    },
    { repository, specIssue: 1, issues },
  )
}

// The issues that a reason names first, as the CLI prints one per line.
function refused(reasons: string[]): number[] {
  return reasons.map((reason) => Number(/^#(\d+)/.exec(reason)?.[1]))
}

test("propose refuses each issue that must not run, and lets the rest through", async () => {
  const result = await propose(
    "acme/shop",
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
  )
  expect(result.proposed).toBe(false)
  if (result.proposed) return
  // 2 is free. 6 waits on 2, which is in the list. 7 waits on a blocker that
  // a merged pull request into the default branch closed.
  expect(refused(result.reasons)).toEqual([
    1, // the spec issue
    3, // sub-issues
    4, // closed
    5, // an open blocker outside the list
    8, // a blocker closed by a commit
    9, // a blocker closed as not planned
    10, // a blocker closed by a merge into another branch
    11, // a blocker the App cannot read
    12, // an open blocker with the same number in another repository
    13, // no such issue
    14, // a blocker GitHub gives as a null node, with FORBIDDEN
    15, // 15 and 16 wait on each other
  ])
})

test("propose refuses a repository that no tickets trigger names", async () => {
  const result = await propose("acme/other", [2])
  expect(result.proposed).toBe(false)
  if (result.proposed) return
  expect(result.reasons).toHaveLength(1)
  expect(result.reasons[0]).toContain("acme/other")
})
