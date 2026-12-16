// The bugs: a ticket claim that stays at `running` after its run ends, so the
// loop stops for good. A pull request that some other branch merged marks the
// ticket done and frees its dependents. A retry that starts a second run while
// a pull request of the old attempt is still open, so two pull requests race
// for one ticket. And a blocker that closed with no merge pushes the owner at
// each tick, not once (ticket loop spec 5.3, 5.4). Each test runs against
// Postgres, with GitHub as GraphQL fixtures read by the real reader.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { endRun } from "../db/approvals"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { getRun, moveRun } from "../db/runs"
import {
  answerTicketCard,
  answerTicketList,
  getTicketClaim,
  getTicketList,
  insertTicketList,
  listTicketCards,
  type NewTicketItem,
} from "../db/tickets"
import { tickets } from "../define/triggers"
import { workspaceBranch } from "../runs/workspace"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { dispatchTickets, type DispatchDeps } from "./dispatch"
import {
  fakeGraphQL,
  mergedCloser,
  type FakeIssue,
  type FakePullRequest,
} from "./fake-github"
import { createGitHubTicketReader } from "./github"
import { retryTicket } from "./retry"

import type { Agent } from "../define"
import type { Notification } from "../notify/channel"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db.close()
  await postgres.stop()
})

const agent = {
  id: "coder",
  triggers: [
    tickets({ label: "ready-for-builder", repositories: ["acme/shop"] }),
  ],
} as unknown as Agent
const registry = { agents: () => [agent] }

// The executor stores the run through the claim, as the real one does, and
// starts nothing.
const executor: DispatchDeps["executor"] = {
  submitWith: (input, create) =>
    create({
      agentId: input.agentId,
      input: input.input,
      title: "Ticket run",
      pool: "api",
    }),
}

type GitHub = {
  issues: Record<number, FakeIssue>
  pulls: Record<number, FakePullRequest>
}

function reader(github: GitHub) {
  return createGitHubTicketReader(fakeGraphQL(github.issues, github.pulls))
}

function tick(github: GitHub, pushes: Notification[]) {
  return dispatchTickets({
    db,
    registry,
    reader: reader(github),
    executor,
    ownerLogin: "owner",
    channel: {
      name: "test",
      send: async (notification) => {
        pushes.push(notification)
      },
    },
    log: () => {},
  })
}

function item(
  issueNumber: number,
  blockedBy: NewTicketItem["blockedBy"] = [],
): NewTicketItem {
  return {
    issueNumber,
    nodeId: `I_${issueNumber}`,
    title: `Ticket ${issueNumber}`,
    body: "Do the thing.",
    blockedBy,
  }
}

async function approveList(
  items: NewTicketItem[],
  specIssue = 1,
): Promise<string> {
  const list = await insertTicketList(db, {
    repository: "acme/shop",
    specIssue,
    items,
  })
  const approved = await answerTicketList(db, {
    listId: list.id,
    answer: "approve",
    version: list.version,
  })
  if (!approved.answered) throw new Error(`not approved: ${approved.reason}`)
  return list.id
}

// The executor's end of a run that succeeded, with the `url` of its result.
async function succeed(runId: string, url: string | null) {
  await moveRun(db, runId, "running")
  return endRun(db, runId, "succeeded", {}, undefined, url)
}

test("a ticket claim moves through its run end, its pull request, and the owner's retry, and a retry waits for the open pull request of the old attempt", async () => {
  await approveList([item(2)])
  const github: GitHub = { issues: { 2: {} }, pulls: {} }
  const pushes: Notification[] = []

  const claimed = (await tick(github, pushes)).claimed
  if (claimed === null) throw new Error("ticket 2 was not claimed")
  // Bug: "the loop never sees the pull request of a ticket run", as the run
  // pushed the branch of its run number. The run carries its ticket, so
  // pr.open names the branch that the loop looks for.
  const first = await getRun(db, claimed.runId)
  if (first === null) throw new Error("the claimed run is missing")
  expect(workspaceBranch("coder", first)).toBe("agent/coder/issue-2-1")

  // The run ends with a pull request of the ticket's repository.
  const ended = await succeed(
    claimed.runId,
    "https://github.com/ACME/shop/pull/7/files",
  )
  expect(ended.ticket).toMatchObject({
    state: "pr_open",
    prUrl: "https://github.com/acme/shop/pull/7",
  })

  // An open pull request keeps the claim. A pull request that closed with no
  // merge needs the owner, with one push.
  github.pulls[7] = { state: "OPEN", headRefName: "agent/coder/issue-2-1" }
  expect((await tick(github, pushes)).moved).toEqual([])
  // Bug: "a pull request whose check failed shows as ready on the home
  // screen". Each tick stores the check state of the open pull request.
  github.pulls[7] = {
    state: "OPEN",
    headRefName: "agent/coder/issue-2-1",
    rollup: "FAILURE",
  }
  await tick(github, pushes)
  expect((await getTicketClaim(db, "acme/shop", 2))?.prChecks).toBe("failed")
  github.pulls[7] = { ...github.pulls[7], rollup: "SUCCESS" }
  await tick(github, pushes)
  expect((await getTicketClaim(db, "acme/shop", 2))?.prChecks).toBe("ready")
  github.pulls[7] = { state: "CLOSED", headRefName: "agent/coder/issue-2-1" }
  const closed = await tick(github, pushes)
  expect(closed.moved).toMatchObject([
    {
      issueNumber: 2,
      state: "needs_human",
      reason: "The pull request #7 closed with no merge.",
    },
  ])
  await tick(github, pushes)
  expect(pushes).toEqual([
    {
      title: "Ticket #2 needs you",
      body: "acme/shop, attempt 1. The pull request #7 closed with no merge.",
      url: `/runs/${claimed.runId}`,
    },
  ])

  // The agent opened a second pull request from the branch of attempt 1. The
  // retry refuses until it closes, as two pull requests would race.
  github.pulls[8] = { state: "OPEN", headRefName: "agent/coder/issue-2-1" }
  const deps = { db, registry, reader: reader(github), executor }
  const key = { repository: "acme/shop", issueNumber: 2, attempt: 1 }
  const refused = await retryTicket(deps, key)
  expect(refused).toMatchObject({
    applied: false,
    reason: "refused",
    message:
      "The pull request https://github.com/acme/shop/pull/8 from agent/coder/issue-2-1 is open. Merge or close it first.",
  })
  expect((await getTicketClaim(db, "acme/shop", 2))?.runId).toBe(claimed.runId)

  github.pulls[8] = { state: "CLOSED", headRefName: "agent/coder/issue-2-1" }
  const retried = await retryTicket(deps, key)
  if (!retried.applied) throw new Error(`no retry: ${retried.message}`)
  expect(retried.claim).toMatchObject({
    state: "running",
    attempt: 2,
    runId: retried.run.id,
    reason: null,
    prUrl: null,
  })
  expect(retried.run.input).toEqual({
    issue: {
      repository: "acme/shop",
      number: 2,
      title: "Ticket 2",
      body: "Do the thing.",
    },
    attempt: 2,
  })
  // A retry takes a new branch, so a branch of attempt 1 never blocks it.
  expect(workspaceBranch("coder", retried.run)).toBe("agent/coder/issue-2-2")
  // A second answer with the same attempt starts no second run.
  expect(await retryTicket(deps, key)).toMatchObject({
    applied: false,
    reason: "moved",
  })

  // A merged pull request from another branch is not the ticket's work. Only
  // the branch of attempt 2 marks the ticket done.
  await succeed(retried.run.id, "https://github.com/acme/shop/pull/9")
  github.pulls[9] = { state: "MERGED", headRefName: "feature/other" }
  expect((await tick(github, pushes)).moved).toMatchObject([
    {
      state: "needs_human",
      reason:
        "The pull request #9 is not from agent/coder/issue-2-2, the branch of this ticket.",
    },
  ])
  const next = await retryTicket(deps, { ...key, attempt: 2 })
  if (!next.applied) throw new Error(`no retry: ${next.message}`)
  await succeed(next.run.id, "https://github.com/acme/shop/pull/10")
  github.pulls[10] = { state: "MERGED", headRefName: "agent/coder/issue-2-3" }
  expect((await tick(github, pushes)).moved).toMatchObject([
    { state: "done", attempt: 3 },
  ])
  // Its one ticket is done, so the next tick ends the list.
  expect((await tick(github, pushes)).closed).toHaveLength(1)
})

test("a run that fails or gives no pull request needs the owner, and its claim leaves running in the same write", async () => {
  await approveList([item(3), item(4)])
  const github: GitHub = { issues: { 3: {}, 4: {} }, pulls: {} }
  const pushes: Notification[] = []

  const failed = (await tick(github, pushes)).claimed
  if (failed === null) throw new Error("ticket 3 was not claimed")
  await moveRun(db, failed.runId, "running")
  const end = await endRun(db, failed.runId, "failed", {
    failure: { message: "The model gave up.", step: 1 },
  })
  const run = await getRun(db, failed.runId)
  expect(end.ticket).toMatchObject({
    state: "needs_human",
    reason: `Run ${run?.number} failed.`,
  })

  // The loop is free again, so the next ticket runs. Its run says "cannot
  // do" with no URL, or cites a pull request of some other repository.
  const none = (await tick(github, pushes)).claimed
  if (none === null) throw new Error("ticket 4 was not claimed")
  const foreign = await succeed(
    none.runId,
    "https://github.com/other/repo/pull/1",
  )
  expect(foreign.ticket?.state).toBe("needs_human")
  expect(foreign.ticket?.reason).toMatch(
    /gave a link that is not a pull request of acme\/shop\.$/,
  )
})

test("a blocker that closed with no merge asks the owner once, and a release lets its dependent run", async () => {
  const blocker = { nodeId: "I_5", repository: "acme/shop", number: 5 }
  const listId = await approveList([item(6, [blocker]), item(7, [blocker])])
  const github: GitHub = {
    issues: {
      6: {
        blockedBy: [{ number: 5, state: "CLOSED", stateReason: "NOT_PLANNED" }],
      },
      7: {
        blockedBy: [{ number: 5, state: "CLOSED", stateReason: "NOT_PLANNED" }],
      },
    },
    pulls: {},
  }
  const pushes: Notification[] = []

  const first = await tick(github, pushes)
  const second = await tick(github, pushes)
  expect(first.claimed).toBeNull()
  expect(second.cards).toEqual([])
  const [card] = first.cards
  expect(first.cards).toHaveLength(1)
  expect(card).toMatchObject({
    listId,
    blocker,
    closeReason: "not_planned",
    state: "pending",
    dependents: [6, 7],
  })
  expect(pushes).toEqual([
    {
      title: "Release 2 dependents, or cancel them?",
      body: "acme/shop#5 closed as not planned. acme/shop waits on it.",
      url: `/tickets#ticket-card-${card?.id}`,
    },
  ])

  if (card === undefined) throw new Error("no card")
  const released = await answerTicketCard(db, {
    cardId: card.id,
    answer: "release",
    version: card.version,
  })
  expect(released.answered).toBe(true)
  expect((await tick(github, pushes)).claimed?.issueNumber).toBe(6)
  expect(pushes).toHaveLength(1)
})

test("a card ends when a merge closes its blocker since, so a cancel cannot drop the dependents of done work", async () => {
  const blocker = { nodeId: "I_8", repository: "acme/shop", number: 8 }
  await approveList([item(9, [blocker])])
  const github: GitHub = {
    issues: {
      9: {
        blockedBy: [{ number: 8, state: "CLOSED", stateReason: "DUPLICATE" }],
      },
    },
    pulls: {},
  }
  const pushes: Notification[] = []
  const [card] = (await tick(github, pushes)).cards
  if (card === undefined) throw new Error("no card")

  // The blocker opens and closes by a merge between two ticks.
  github.issues[9] = {
    blockedBy: [
      {
        number: 8,
        state: "CLOSED",
        stateReason: "COMPLETED",
        closer: mergedCloser,
      },
    ],
  }
  await tick(github, pushes)
  expect(await listTicketCards(db, { state: "pending" })).toEqual([])
  expect(
    await answerTicketCard(db, {
      cardId: card.id,
      answer: "cancel",
      version: card.version,
    }),
  ).toMatchObject({ answered: false, reason: "answered", state: "closed" })
})

// Bug: "a cancel leaves a ticket that can never run". A ticket that waits on
// a dependent of the blocker, not on the blocker itself, must leave the list
// with it, and the card and its push count it (spec 5.4).
test("a cancel drops every ticket that waits on the blocker, directly or through others", async () => {
  const blocker = { nodeId: "I_20", repository: "acme/shop", number: 20 }
  const pinned = (n: number) => ({
    nodeId: `I_${n}`,
    repository: "acme/shop",
    number: n,
  })
  // #21 waits on #20, #22 on #21, and #23 on #22. #24 waits on nothing.
  const listId = await approveList([
    item(21, [blocker]),
    item(22, [pinned(21)]),
    item(23, [pinned(22)]),
    item(24),
  ])
  const notPlanned = {
    number: 20,
    state: "CLOSED" as const,
    stateReason: "NOT_PLANNED" as const,
  }
  const github: GitHub = {
    issues: {
      21: { blockedBy: [notPlanned] },
      22: { blockedBy: [{ number: 21, state: "OPEN" as const }] },
      23: { blockedBy: [{ number: 22, state: "OPEN" as const }] },
      24: {},
    },
    pulls: {},
  }
  const pushes: Notification[] = []
  const [card] = (await tick(github, pushes)).cards
  if (card === undefined) throw new Error("no card")
  expect(card.dependents).toEqual([21, 22, 23])
  expect(pushes[0]?.title).toBe("Release 3 dependents, or cancel them?")

  const cancelled = await answerTicketCard(db, {
    cardId: card.id,
    answer: "cancel",
    version: card.version,
  })
  expect(cancelled.answered).toBe(true)
  const list = await getTicketList(db, listId)
  expect(
    list?.items.map((i) => [i.issueNumber, i.cancelledAt !== null]),
  ).toEqual([
    [21, true],
    [22, true],
    [23, true],
    [24, false],
  ])
})

// Bug: the owner approves a second spec while a ticket of the first one
// needs them. Retry then looks in the newest list of the repository, finds
// no such ticket, and refuses.
test("a retry runs the ticket from its own list when another spec of the repository has a newer approved list", async () => {
  // The tests above leave live claims, and the loop runs one at a time.
  await db.query(
    `UPDATE ticket_claims SET state = 'done', reason = NULL,
       pr_url = 'https://github.com/acme/shop/pull/1'`,
  )
  const own = await approveList([item(31)], 30)
  const github: GitHub = { issues: { 31: {} }, pulls: {} }
  const claimed = (await tick(github, [])).claimed
  if (claimed === null) throw new Error("ticket 31 was not claimed")
  await succeed(claimed.runId, null)
  await approveList([item(41)], 40)

  const retried = await retryTicket(
    { db, registry, reader: reader(github), executor },
    { repository: "acme/shop", issueNumber: 31, attempt: 1 },
  )
  if (!retried.applied) throw new Error(`no retry: ${retried.message}`)
  expect(retried.claim).toMatchObject({ listId: own, attempt: 2 })
})
