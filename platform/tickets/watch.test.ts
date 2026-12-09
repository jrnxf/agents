// The bugs (ticket loop spec 5.1.1, 5.2.1): the owner labels a spec and must
// still run `agents tickets propose` by hand; the service proposes a list
// before the last sub-issue exists, or proposes a denied list again; and the
// label of a spec that gets its sub-issues a minute later starts a run of the
// `issueLabel` trigger on the spec. Each tick runs against Postgres, with
// GitHub as GraphQL fixtures read by the real reader.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun } from "../db/runs"
import {
  answerTicketList,
  insertTicketList,
  listTicketLists,
} from "../db/tickets"
import { issueLabel, tickets } from "../define/triggers"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { receiveDelivery, signBody } from "../triggers/webhook"
import { dispatchTickets, type DispatchDeps } from "./dispatch"
import { fakeGraphQL, type FakeIssue } from "./fake-github"
import { createGitHubTicketReader } from "./github"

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

beforeEach(async () => {
  await db.query(
    `TRUNCATE ticket_lists, ticket_spec_watches, issue_label_waits,
       webhook_deliveries CASCADE`,
  )
  await db.query("DELETE FROM runs")
})

// The ticket agent of jrnxf/kb in round 1: its own label, one repository.
const ticketAgent = {
  id: "ticket-agent",
  triggers: [
    tickets({ label: "ready-for-ticket", repositories: ["acme/shop"] }),
  ],
} as unknown as Agent

// The builder of round 1: one label for a lone issue and for the tickets of
// any repository.
const builder = {
  id: "builder",
  triggers: [
    issueLabel({ label: "ready-for-builder" }),
    tickets({ label: "ready-for-builder" }),
  ],
} as unknown as Agent

// The executor stores each run, as the real one does, and starts nothing.
const executor: DispatchDeps["executor"] = {
  submitWith: (input, create) =>
    create({
      agentId: input.agentId,
      input: input.input,
      title: "Ticket run",
      pool: "api",
    }),
  submit: (input) =>
    createRun(db, {
      agentId: input.agentId,
      trigger: input.trigger,
      input: input.input,
      title: "Label run",
      pool: "api",
      ...(input.issue === undefined ? {} : { issue: input.issue }),
      ...(input.repository === undefined
        ? {}
        : { repository: input.repository }),
    }),
}

function tick(
  agents: Agent[],
  github: Record<number, FakeIssue>,
  pushes: Notification[] = [],
) {
  return dispatchTickets({
    db,
    registry: { agents: () => agents },
    reader: createGitHubTicketReader(fakeGraphQL(github)),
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

// A spec of acme/shop with the label of the ticket agent from the owner.
function spec(subIssueNumbers: number[]): FakeIssue {
  return { labels: ["ready-for-ticket"], subIssueNumbers }
}

test("a labeled spec with sub-issues becomes one list after 2 quiet ticks, in blocker order, with one push", async () => {
  const github: Record<number, FakeIssue> = {
    1: spec([2, 3, 4]),
    // #2 waits on #4, so #4 comes first.
    2: { blockedBy: [{ number: 4, state: "OPEN" }] },
    3: {},
    4: {},
  }
  const pushes: Notification[] = []

  // The first tick sees the set, and 2 more ticks confirm it.
  for (const _ of [1, 2]) {
    const report = await tick([ticketAgent], github, pushes)
    expect(report.watch.proposed).toEqual([])
  }
  const third = await tick([ticketAgent], github, pushes)
  expect(third.watch.proposed).toHaveLength(1)
  const fourth = await tick([ticketAgent], github, pushes)
  expect(fourth.watch.proposed).toEqual([])

  const lists = await listTicketLists(db)
  expect(lists).toHaveLength(1)
  expect(lists[0]).toMatchObject({
    repository: "acme/shop",
    specIssue: 1,
    state: "pending",
    proposedBy: "service",
  })
  expect(lists[0]?.items.map((item) => item.issueNumber)).toEqual([3, 4, 2])
  expect(pushes).toEqual([
    {
      title: "Approve 3 tickets for acme/shop?",
      body: "Spec issue #1. The service proposed its open sub-issues.",
      url: "/",
    },
  ])
})

test("a new sub-issue during the quiet ticks starts the count again", async () => {
  const github: Record<number, FakeIssue> = { 1: spec([2, 3]), 2: {}, 3: {} }
  await tick([ticketAgent], github)
  // /to-tickets adds the third sub-issue before the second tick.
  github[1] = spec([2, 3, 4])
  github[4] = {}
  for (const _ of [1, 2]) {
    const report = await tick([ticketAgent], github)
    expect(report.watch.proposed).toEqual([])
  }
  const last = await tick([ticketAgent], github)
  expect(last.watch.proposed.map((list) => list.specIssue)).toEqual([1])
  expect(last.watch.proposed[0]?.items.map((item) => item.issueNumber)).toEqual(
    [2, 3, 4],
  )
})

test("a spec whose list the owner denied is never proposed again by the service", async () => {
  const list = await insertTicketList(db, {
    repository: "acme/shop",
    specIssue: 1,
    items: [2, 3].map((issueNumber) => ({
      issueNumber,
      nodeId: `I_${issueNumber}`,
      title: `Ticket ${issueNumber}`,
      body: "Do the thing.",
      blockedBy: [],
    })),
  })
  const denied = await answerTicketList(db, {
    listId: list.id,
    answer: "deny",
    version: list.version,
  })
  expect(denied.answered).toBe(true)

  const github: Record<number, FakeIssue> = { 1: spec([2, 3]), 2: {}, 3: {} }
  for (const _ of [1, 2, 3, 4]) {
    const report = await tick([ticketAgent], github)
    expect(report.watch.proposed).toEqual([])
  }
  expect(await listTicketLists(db)).toHaveLength(1)
})

// The owner's label event on issue `number` of acme/shop, signed as the
// GitHub App sends it. The issue is lone at the time of the label.
async function label(number: number, deliveryId: string) {
  const body = new TextEncoder().encode(
    JSON.stringify({
      action: "labeled",
      label: { name: "ready-for-builder" },
      issue: {
        number,
        title: `Issue ${number}`,
        body: "Do the thing.",
        state: "open",
        parent_issue_url: null,
        sub_issues_summary: { total: 0, completed: 0, percent_completed: 0 },
      },
      repository: { full_name: "acme/shop" },
      sender: { login: "owner" },
    }),
  )
  return receiveDelivery(
    {
      registry: { agents: () => [builder] },
      db,
      executor,
      webhookSecrets: { github: "secret" },
      ownerLogin: "owner",
      log: () => {},
    },
    {
      agentId: "github",
      headers: new Headers({
        "x-hub-signature-256": signBody("secret", body),
        "x-github-delivery": deliveryId,
        "x-github-event": "issues",
      }),
      body,
      receivedAt: new Date(),
    },
  )
}

test("a label whose issue gets sub-issues within 2 ticks starts no run, and its spec is proposed; a lone issue runs after 2 ticks", async () => {
  // /to-spec labels #7 before /to-tickets adds its sub-issues. #10 stays a
  // lone issue.
  const github: Record<number, FakeIssue> = {
    7: { labels: ["ready-for-builder"] },
    10: { labels: ["ready-for-builder"] },
  }
  expect((await label(7, "d-7")).kind).toBe("waiting")
  expect((await label(10, "d-10")).kind).toBe("waiting")

  await tick([builder], github)
  github[7] = { labels: ["ready-for-builder"], subIssueNumbers: [8, 9] }
  github[8] = {}
  github[9] = {}
  const second = await tick([builder], github)
  expect(second.watch.dropped.map((one) => one.issueNumber)).toEqual([7])
  expect(second.watch.started.map((one) => one.issueNumber)).toEqual([10])

  const runs = await db.query<{ issue: number; input: unknown }>(
    "SELECT issue_number AS issue, input FROM runs WHERE agent_id = 'builder'",
  )
  expect(runs).toEqual([{ issue: 10, input: "Issue 10\n\nDo the thing." }])

  // The spec of the label is the ticket loop's now: the service proposes it
  // after its own quiet ticks, also with no repository in the trigger.
  const proposed = []
  for (const _ of [1, 2, 3]) {
    proposed.push(...(await tick([builder], github)).watch.proposed)
  }
  expect(proposed.map((list) => [list.specIssue, list.proposedBy])).toEqual([
    [7, "service"],
  ])
})
