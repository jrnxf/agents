// The bug: a spec issue stays open at 3/3 sub-issues done, so the owner closes
// it by hand (ticket loop spec 9). Or the service closes a spec that has a
// ticket not planned, comments twice on a spec, or hides that the App lacks
// the permission. One tick runs against Postgres, with GitHub as fixtures read
// by the real spec client.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  answerTicketList,
  getTicketList,
  insertTicketList,
  listRecentClosedLists,
  listUnsettledSpecs,
  setSpecClose,
} from "../db/tickets"
import { tickets } from "../define/triggers"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { dispatchTickets } from "./dispatch"
import {
  fakeGraphQL,
  fakeIssueWriter,
  fakeSpecGraphQL,
  type FakeSpec,
} from "./fake-github"
import {
  createGitHubSpecClient,
  createGitHubTicketReader,
  SpecWriteFailed,
} from "./github"
import {
  closedOnGitHubNote,
  permissionMessage,
  readFailedMessage,
  settleSpecs,
} from "./spec-close"

import type { Agent } from "../define"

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

// An approved list of one ticket, `specIssue + 1`.
async function approvedList(specIssue: number) {
  const list = await insertTicketList(db, {
    repository: "acme/shop",
    specIssue,
    items: [
      {
        issueNumber: specIssue + 1,
        nodeId: `I_${specIssue + 1}`,
        title: "Ticket",
        body: "Do the thing.",
        blockedBy: [],
      },
    ],
  })
  const approved = await answerTicketList(db, {
    listId: list.id,
    answer: "approve",
    version: list.version,
  })
  if (!approved.answered) throw new Error(`not approved: ${approved.reason}`)
  return list
}

// A list that ended, as `closeEndedTicketList` leaves it.
async function closedList(specIssue: number): Promise<string> {
  const list = await approvedList(specIssue)
  await db.query(
    "UPDATE ticket_lists SET state = 'closed', closed_at = now() WHERE id = $1",
    [list.id],
  )
  return list.id
}

function settle(specs: Record<number, FakeSpec>, status = 200) {
  const writer = fakeIssueWriter(status, specs)
  const said: string[] = []
  const run = () =>
    settleSpecs({
      db,
      github: createGitHubSpecClient(fakeSpecGraphQL(specs), writer.client),
      log: (message) => said.push(message),
    })
  return { ...writer, said, run }
}

const done = (number: number, pullRequest: number) => ({ number, pullRequest })
const kinds = (calls: { change: object }[]) =>
  calls.map((call) => Object.keys(call.change)[0])

test("a list that ended with every sub-issue completed gets one comment of its merged pull requests and one close, and a second tick does nothing", async () => {
  const id = await closedList(10)
  const github = settle({
    10: { subIssues: [done(11, 21), done(12, 22), done(13, 22)] },
  })

  await github.run()
  expect(github.calls).toEqual([
    {
      repository: "acme/shop",
      number: 10,
      status: 200,
      change: {
        comment: [
          "Every ticket of this spec is done, so the service closes it.",
          "",
          "Merged pull requests:",
          "",
          "- #21 Pull request 21 (closes #11)",
          "- #22 Pull request 22 (closes #12)",
          "",
          `<!-- agents:spec-close:${id} -->`,
        ].join("\n"),
      },
    },
    {
      repository: "acme/shop",
      number: 10,
      status: 200,
      change: { close: "completed" },
    },
  ])
  expect((await getTicketList(db, id))?.specClose).toBe("closed")

  await github.run()
  expect(github.calls).toHaveLength(2)
})

test("a spec with a sub-issue closed as not planned stays open, and the console says why", async () => {
  const id = await closedList(20)
  const github = settle({
    20: {
      subIssues: [
        done(21, 31),
        { number: 22, stateReason: "NOT_PLANNED" },
        { number: 23, state: "OPEN" },
      ],
    },
  })

  await github.run()
  await github.run()
  expect(github.calls).toEqual([])
  const stored = await getTicketList(db, id)
  expect(stored?.specClose).toBe("kept")
  expect(stored?.specCloseNote).toBe(
    "Spec #20 stays open: #22 closed as not planned, #23 is open.",
  )
  // The second tick finds the list settled and says nothing more.
  expect(github.said).toEqual([stored?.specCloseNote ?? ""])
})

test("the dispatcher tick that ends a list is followed by a tick that settles its spec, and a third does nothing", async () => {
  const list = await approvedList(30)
  const writer = fakeIssueWriter()
  const agent = {
    id: "coder",
    triggers: [
      tickets({ label: "ready-for-builder", repositories: ["acme/shop"] }),
    ],
  } as unknown as Agent
  const tick = () =>
    dispatchTickets({
      db,
      registry: { agents: () => [agent] },
      reader: createGitHubTicketReader(
        fakeGraphQL({ 31: { title: "Ticket", labels: ["ready-for-builder"] } }),
      ),
      specs: createGitHubSpecClient(
        fakeSpecGraphQL({ 30: { subIssues: [done(31, 41)] } }),
        writer.client,
      ),
      // The executor stores the run through the claim, and starts nothing.
      executor: {
        submitWith: (input, create) =>
          create({
            agentId: input.agentId,
            input: input.input,
            title: "Ticket run",
            pool: "api",
          }),
      },
      ownerLogin: "owner",
      log: () => {},
    })

  const first = await tick()
  expect(first.claimed?.issueNumber).toBe(31)
  await db.query(
    "UPDATE ticket_claims SET state = 'done', pr_url = 'https://github.com/acme/shop/pull/41' WHERE run_id = $1",
    [first.claimed?.runId],
  )
  expect((await tick()).closed).toEqual([list.id])
  expect(writer.calls).toEqual([])
  await tick()
  expect(kinds(writer.calls)).toEqual(["comment", "close"])
  await tick()
  expect(writer.calls).toHaveLength(2)
})

test("a 403 stores the permission message and keeps the spec open, and a later tick with the permission posts one comment and closes", async () => {
  const id = await closedList(40)
  const github = settle({ 40: { subIssues: [done(41, 51)] } }, 403)

  await github.run()
  const stored = await getTicketList(db, id)
  expect(github.said).toEqual([
    expect.stringContaining(`acme/shop: ${permissionMessage(40)}`),
  ])
  expect(stored?.specCloseFailure).toBe("denied")
  expect(stored?.specClose).toBe("blocked")
  expect(stored?.specCloseNote).toBe(permissionMessage(40))

  github.answer.status = 200
  await github.run()
  expect(kinds(github.calls.filter((call) => call.status === 200))).toEqual([
    "comment",
    "close",
  ])
  expect((await getTicketList(db, id))?.specClose).toBe("closed")
})

test("a sub-issue that GitHub closes a moment after the list ended does not keep the spec open for good, and a 403 is logged once", async () => {
  const id = await closedList(60)
  const specs: Record<number, FakeSpec> = {
    60: { subIssues: [done(61, 71), { number: 62, state: "OPEN" }] },
  }
  const github = settle(specs, 403)
  await github.run()
  expect((await getTicketList(db, id))?.specClose).toBe("kept")

  specs[60] = { subIssues: [done(61, 71), done(62, 72)] }
  await github.run()
  expect((await getTicketList(db, id))?.specClose).toBe("blocked")
  await github.run()
  await github.run()
  expect(
    github.said.filter((line) => line.includes(permissionMessage(60))),
  ).toHaveLength(1)

  // End it, so the lists of the next tests share no open work with it.
  github.answer.status = 200
  await github.run()
  expect((await getTicketList(db, id))?.specClose).toBe("closed")
})

test("a 403 on the close after the comment posted keeps the comment and posts no second one", async () => {
  const id = await closedList(50)
  const writes = fakeIssueWriter()
  const specs = fakeSpecGraphQL({ 50: { subIssues: [done(51, 61)] } })
  const said: string[] = []
  const deps = {
    db,
    github: createGitHubSpecClient(specs, {
      // The comment passes, and GitHub refuses the close.
      writeIssue: (repository, number, change) => {
        writes.answer.status = "close" in change ? 403 : 200
        return writes.client.writeIssue(repository, number, change)
      },
    }),
    log: (message: string) => said.push(message),
  }

  await settleSpecs(deps)
  expect((await getTicketList(db, id))?.specClose).toBe("commented")
  expect(said).toEqual([expect.stringContaining(permissionMessage(50))])

  writes.answer.status = 200
  await settleSpecs({
    ...deps,
    github: createGitHubSpecClient(specs, writes.client),
  })
  expect(kinds(writes.calls)).toEqual(["comment", "close", "close"])
  expect((await getTicketList(db, id))?.specClose).toBe("closed")
})

test("a write that GitHub fails with a 500 keeps the spec open with a note for the console, and the later close stores its time", async () => {
  const id = await closedList(70)
  const github = settle({ 70: { subIssues: [done(71, 81)] } }, 500)

  await github.run()
  const failed = await getTicketList(db, id)
  // Only a 403 is `blocked`. The state stays as it was, for the next tick.
  expect(failed?.specClose).toBeNull()
  expect(failed?.specCloseNote).toContain("500")
  expect(failed?.specCloseFailure).toBe("failed")
  expect(failed?.specClosedAt).toBeNull()

  github.answer.status = 200
  await github.run()
  const closed = await getTicketList(db, id)
  expect(closed?.specClose).toBe("closed")
  expect(closed?.specCloseNote).toBeNull()
  expect(closed?.specCloseFailure).toBeNull()
  expect(closed?.specClosedAt).toBeInstanceOf(Date)

  // A later store of the list keeps the time of the close.
  await setSpecClose(db, id, { state: "closed", note: "A later note." })
  expect((await getTicketList(db, id))?.specClosedAt).toEqual(
    closed?.specClosedAt ?? null,
  )
})

test("a second list of a spec that the service closed through the first list does not say that someone else closed it", async () => {
  const first = await closedList(100)
  const second = await closedList(100)
  // The service stores its close in milliseconds, and Postgres keeps the close
  // of a list in microseconds. In one millisecond, the close of the second
  // list can sort after the service close, so the lists close 1s apart first.
  await db.query(
    "UPDATE ticket_lists SET closed_at = now() - interval '2 seconds' WHERE id = $1",
    [first],
  )
  await db.query(
    "UPDATE ticket_lists SET closed_at = now() - interval '1 second' WHERE id = $1",
    [second],
  )
  const specs: Record<number, FakeSpec> = {
    100: { subIssues: [done(101, 111)] },
  }
  const github = settle(specs)
  // The first tick settles the older list. The fake then reads the spec as
  // closed, as GitHub does after the close.
  await settleSpecs({
    db,
    github: {
      ...createGitHubSpecClient(fakeSpecGraphQL(specs), github.client),
      close: async (repository, number) => {
        await github.client.writeIssue(repository, number, {
          close: "completed",
        })
        specs[100] = { state: "CLOSED", subIssues: [done(101, 111)] }
        return { byOther: false }
      },
    },
    log: () => {},
  })

  const a = await getTicketList(db, first)
  const b = await getTicketList(db, second)
  expect(a?.specClosedAt).toBeInstanceOf(Date)
  expect(b?.specClose).toBe("closed")
  expect(b?.specCloseNote).not.toBe(closedOnGitHubNote(100))
  expect(kinds(github.calls)).toEqual(["comment", "close"])
})

test("the Tickets card keeps a refused spec close until it settles, and drops a settled list after a day", async () => {
  const refused = await closedList(90)
  const kept = await closedList(92)
  const fresh = await closedList(94)
  await db.query(
    "UPDATE ticket_lists SET closed_at = now() - interval '3 days', spec_close_state = 'blocked' WHERE id = $1",
    [refused],
  )
  await db.query(
    "UPDATE ticket_lists SET closed_at = now() - interval '3 days', spec_close_state = 'kept' WHERE id = $1",
    [kept],
  )
  await db.query(
    "UPDATE ticket_lists SET spec_close_state = 'closed' WHERE id = $1",
    [fresh],
  )

  const shown = (await listRecentClosedLists(db)).map((list) => list.id)
  expect(shown).toContain(refused)
  expect(shown).toContain(fresh)
  expect(shown).not.toContain(kept)
  // A full card keeps the refused close, though newer settled lists fill it.
  expect(
    (await listRecentClosedLists(db, { limit: 1 })).map((list) => list.id),
  ).toEqual([refused])
})

test("a comment whose store fails is not posted again at the next tick", async () => {
  const id = await closedList(130)
  // The store of `commented` after the comment fails once, as a database
  // blip does. A sequence is not rolled back with the failed update.
  await db.query(`
    CREATE SEQUENCE spec_130_store;
    CREATE FUNCTION spec_130_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.spec_close_state = 'commented' AND NEW.spec_close_note IS NULL
        AND nextval('spec_130_store') = 1 THEN
        RAISE EXCEPTION 'the store failed';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER spec_130_fail BEFORE UPDATE ON ticket_lists
      FOR EACH ROW WHEN (NEW.spec_issue = 130) EXECUTE FUNCTION spec_130_fail();
  `)
  try {
    const specs = { 130: { subIssues: [done(131, 141)] } }
    const github = settle(specs)
    const client = createGitHubSpecClient(fakeSpecGraphQL(specs), github.client)
    // The comment goes through, then GitHub answers 500 to the close.
    await settleSpecs({
      db,
      github: {
        ...client,
        comment: async (repository, number, body) => {
          await client.comment(repository, number, body)
          github.answer.status = 500
        },
      },
      log: () => {},
    }).catch(() => {})
    github.answer.status = 200
    await github.run()

    expect(kinds(github.calls).filter((k) => k === "comment")).toHaveLength(1)
    expect((await getTicketList(db, id))?.specClose).toBe("closed")
  } finally {
    await db.query(`
      DROP TRIGGER spec_130_fail ON ticket_lists;
      DROP FUNCTION spec_130_fail();
      DROP SEQUENCE spec_130_store;
    `)
  }
})

test("a close that went through but whose store failed counts as closed by the service", async () => {
  const id = await closedList(140)
  // The store of `closed` after the close fails once.
  await db.query(`
    CREATE SEQUENCE spec_140_store;
    CREATE FUNCTION spec_140_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.spec_close_state = 'closed' AND nextval('spec_140_store') = 1 THEN
        RAISE EXCEPTION 'the store failed';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER spec_140_fail BEFORE UPDATE ON ticket_lists
      FOR EACH ROW WHEN (NEW.spec_issue = 140) EXECUTE FUNCTION spec_140_fail();
  `)
  try {
    const specs: Record<number, FakeSpec> = {
      140: { subIssues: [done(141, 151)] },
    }
    const github = settle(specs)
    const client = createGitHubSpecClient(fakeSpecGraphQL(specs), github.client)
    const said: string[] = []
    // The database error goes to the log, and no GitHub failure is stored.
    await settleSpecs({
      db,
      github: {
        ...client,
        close: async (repository, number) => {
          const answer = await client.close(repository, number)
          specs[140] = { state: "CLOSED", subIssues: [done(141, 151)] }
          return answer
        },
      },
      log: (message) => said.push(message),
    })
    expect(said.filter((line) => line.includes("#140"))).toEqual([
      expect.stringContaining("the store failed"),
    ])
    expect((await getTicketList(db, id))?.specCloseFailure).toBeNull()
    await github.run()

    const stored = await getTicketList(db, id)
    expect(stored?.specClose).toBe("closed")
    expect(stored?.specCloseNote).toBeNull()
    expect(stored?.specClosedAt).toBeInstanceOf(Date)
    expect(kinds(github.calls)).toEqual(["comment", "close"])
  } finally {
    await db.query(`
      DROP TRIGGER spec_140_fail ON ticket_lists;
      DROP FUNCTION spec_140_fail();
      DROP SEQUENCE spec_140_store;
    `)
  }
})

test("a spec that GitHub refused to close and the owner closed by hand says it closed outside the service", async () => {
  const id = await closedList(150)
  const specs: Record<number, FakeSpec> = {
    150: { subIssues: [done(151, 161)] },
  }
  const github = settle(specs)
  const client = createGitHubSpecClient(fakeSpecGraphQL(specs), github.client)
  // The comment goes through, then GitHub answers 403 to the close.
  await settleSpecs({
    db,
    github: {
      ...client,
      comment: async (repository, number, body) => {
        await client.comment(repository, number, body)
        github.answer.status = 403
      },
    },
    log: () => {},
  })
  const refused = await getTicketList(db, id)
  expect(refused?.specClose).toBe("commented")
  expect(refused?.specCloseFailure).toBe("denied")

  specs[150] = { state: "CLOSED", subIssues: [done(151, 161)] }
  await github.run()
  const stored = await getTicketList(db, id)
  expect(stored?.specClose).toBe("closed")
  expect(stored?.specCloseNote).toBe(closedOnGitHubNote(150))
  expect(stored?.specClosedAt).toBeNull()
})

test("a comment that GitHub answered with a 502 but posted is not posted again", async () => {
  const id = await closedList(160)
  const specs: Record<number, FakeSpec> = {
    160: { subIssues: [done(161, 171)] },
  }
  const github = settle(specs)
  const client = createGitHubSpecClient(fakeSpecGraphQL(specs), github.client)
  // The comment lands on the spec, and the answer is lost as a 502.
  await settleSpecs({
    db,
    github: {
      ...client,
      comment: async (repository, number, body) => {
        await client.comment(repository, number, body)
        specs[160] = {
          ...specs[160],
          subIssues: [done(161, 171)],
          comments: [body],
        }
        throw new SpecWriteFailed(502, "GitHub answered 502.")
      },
    },
    log: () => {},
  })
  await github.run()

  expect(kinds(github.calls)).toEqual(["comment", "close"])
  expect((await getTicketList(db, id))?.specClose).toBe("closed")
})

test("a spec whose read fails each tick says why, and with no spec client the card leaves its list out", async () => {
  const id = await closedList(180)
  const said: string[] = []
  const client = settle({}).client
  const deps = {
    db,
    github: {
      ...createGitHubSpecClient(fakeSpecGraphQL({}), client),
      readSpec: () => Promise.reject(new Error("GraphQL answered 502")),
    },
    log: (message: string) => said.push(message),
  }
  await settleSpecs(deps)
  await settleSpecs(deps)

  const stored = await getTicketList(db, id)
  expect(stored?.specClose).toBeNull()
  expect(stored?.specCloseNote).toBeNull()
  expect(stored?.specReadFailedAt).toBeInstanceOf(Date)
  expect(said.filter((line) => line.includes("#180"))).toEqual([
    expect.stringContaining(readFailedMessage(180)),
  ])
  const shown = async (unsettled: boolean) =>
    (await listRecentClosedLists(db, { unsettled })).map((list) => list.id)
  expect(await shown(true)).toContain(id)
  expect(await shown(false)).not.toContain(id)
})

test("a spec closed by hand after the comment, with no close request sent, says it closed outside the service", async () => {
  const id = await closedList(190)
  // The comment is on the spec. The service stopped before the close.
  await db.query(
    "UPDATE ticket_lists SET spec_close_state = 'commented', spec_comment_posted_at = now() WHERE id = $1",
    [id],
  )
  const github = settle({
    190: { state: "CLOSED", subIssues: [done(191, 201)] },
  })
  await github.run()

  const stored = await getTicketList(db, id)
  expect(stored?.specClose).toBe("closed")
  expect(stored?.specCloseNote).toBe(closedOnGitHubNote(190))
  expect(stored?.specClosedAt).toBeNull()
  expect(github.calls).toEqual([])
})

test("lists whose close or read fails at each tick, or that wait as kept, do not starve a list that just closed", async () => {
  const refused = await closedList(200)
  const unread = await closedList(204)
  const kept = await closedList(206)
  const fresh = await closedList(202)
  await db.query(
    "UPDATE ticket_lists SET closed_at = now() - interval '2 days', spec_close_state = 'blocked', spec_close_failure = 'denied' WHERE id = $1",
    [refused],
  )
  await db.query(
    "UPDATE ticket_lists SET closed_at = now() - interval '2 days', spec_read_failed_at = now() WHERE id = $1",
    [unread],
  )
  await db.query(
    "UPDATE ticket_lists SET closed_at = now() - interval '30 minutes', spec_close_state = 'kept' WHERE id = $1",
    [kept],
  )
  // The batch takes the new list before the older ones, so a full batch of
  // them still leaves room for it.
  const batch = (await listUnsettledSpecs(db, 100)).map((list) => list.id)
  expect(batch.indexOf(fresh)).toBeGreaterThanOrEqual(0)
  for (const older of [refused, unread, kept]) {
    expect(batch.indexOf(fresh)).toBeLessThan(batch.indexOf(older))
  }
})

test("a close that GitHub refuses at each tick logs once and writes the row no more", async () => {
  const id = await closedList(210)
  const specs: Record<number, FakeSpec> = {
    210: { subIssues: [done(211, 221)] },
  }
  const github = settle(specs)
  const client = createGitHubSpecClient(fakeSpecGraphQL(specs), {
    // The comment passes, and GitHub refuses each close.
    writeIssue: (repository, number, change) => {
      github.answer.status = "close" in change ? 403 : 200
      return github.client.writeIssue(repository, number, change)
    },
  })
  const deps = {
    db,
    github: client,
    log: (line: string) => github.said.push(line),
  }
  const version = async () =>
    (
      await db.query<{ xmin: string }>(
        "SELECT xmin::text FROM ticket_lists WHERE id = $1",
        [id],
      )
    )[0]?.xmin

  await settleSpecs(deps)
  const first = await version()
  await settleSpecs(deps)
  await settleSpecs(deps)

  expect(kinds(github.calls)).toEqual(["comment", "close", "close", "close"])
  expect(await version()).toBe(first)
  expect(github.said.filter((line) => line.includes("#210"))).toHaveLength(1)
  expect((await getTicketList(db, id))?.specCloseFailure).toBe("denied")
})

test("a later list of a spec posts its own comment, though the comment of an earlier list is on the spec", async () => {
  const id = await closedList(230)
  const github = settle({
    230: {
      subIssues: [done(231, 241)],
      comments: ["Earlier.\n\n<!-- agents:spec-close:an-earlier-list -->"],
    },
  })
  await github.run()

  expect(kinds(github.calls)).toEqual(["comment", "close"])
  expect((await getTicketList(db, id))?.specClose).toBe("closed")
})

test("a spec that a person closed between the read and the close says it closed outside the service", async () => {
  const id = await closedList(250)
  const specs: Record<number, FakeSpec> = {
    250: { subIssues: [done(251, 261)] },
  }
  const github = settle(specs)
  const client = createGitHubSpecClient(fakeSpecGraphQL(specs), github.client)
  await settleSpecs({
    db,
    github: {
      ...client,
      // The owner closes the spec while the comment is posted.
      comment: async (repository, number, body) => {
        await client.comment(repository, number, body)
        specs[250] = {
          ...specs[250],
          subIssues: [done(251, 261)],
          state: "CLOSED",
          closedBy: "User",
        }
      },
    },
    log: () => {},
  })

  const stored = await getTicketList(db, id)
  expect(stored?.specClose).toBe("closed")
  expect(stored?.specCloseNote).toBe(closedOnGitHubNote(250))
  expect(stored?.specClosedAt).toBeNull()
})

test("a spec that the service closed for a list before a reopen does not count for a later list", async () => {
  const earlier = await closedList(270)
  const later = await closedList(270)
  await db.query(
    "UPDATE ticket_lists SET closed_at = now() - interval '2 days', spec_close_state = 'closed', spec_closed_at = now() - interval '2 days' WHERE id = $1",
    [earlier],
  )
  // The spec was opened again, and a person closed it after the later list.
  const github = settle({
    270: { state: "CLOSED", closedBy: "User", subIssues: [done(271, 281)] },
  })
  await github.run()

  expect((await getTicketList(db, later))?.specCloseNote).toBe(
    closedOnGitHubNote(270),
  )
})

test("a list whose store fails at each tick does not stop the other lists or the dispatch", async () => {
  const broken = await closedList(300)
  const other = await closedList(302)
  await approvedList(304)
  await db.query(`
    CREATE FUNCTION spec_300_fail() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'the store failed';
    END $$;
    CREATE TRIGGER spec_300_fail BEFORE UPDATE ON ticket_lists
      FOR EACH ROW WHEN (NEW.spec_issue = 300) EXECUTE FUNCTION spec_300_fail();
  `)
  try {
    const writer = fakeIssueWriter()
    const agent = {
      id: "coder",
      triggers: [
        tickets({ label: "ready-for-builder", repositories: ["acme/shop"] }),
      ],
    } as unknown as Agent
    const said: string[] = []
    const result = await dispatchTickets({
      db,
      registry: { agents: () => [agent] },
      reader: createGitHubTicketReader(
        fakeGraphQL({
          305: { title: "Ticket", labels: ["ready-for-builder"] },
        }),
      ),
      specs: createGitHubSpecClient(
        fakeSpecGraphQL({
          300: { subIssues: [done(301, 311)] },
          302: { subIssues: [done(303, 313)] },
        }),
        writer.client,
      ),
      executor: {
        submitWith: (input, create) =>
          create({
            agentId: input.agentId,
            input: input.input,
            title: "Ticket run",
            pool: "api",
          }),
      },
      ownerLogin: "owner",
      log: (line) => said.push(line),
    })

    expect(result.claimed?.issueNumber).toBe(305)
    expect((await getTicketList(db, other))?.specClose).toBe("closed")
    expect((await getTicketList(db, broken))?.specClose).toBeNull()
    expect(said).toContainEqual(expect.stringContaining("#300"))
    // The store of the comment fails, so the broken list stops before its
    // close.
    expect(kinds(writer.calls.filter((call) => call.number === 300))).toEqual([
      "comment",
    ])
  } finally {
    await db.query(`
      DROP TRIGGER spec_300_fail ON ticket_lists;
      DROP FUNCTION spec_300_fail();
    `)
  }
})

test("a spec that a person closed after the read says so, though the service closed it for a list before", async () => {
  const id = await closedList(320)
  const earlier = await closedList(320)
  // The service closed the spec for the other list after this list closed.
  // Then the spec was opened again.
  await db.query(
    "UPDATE ticket_lists SET spec_close_state = 'closed', spec_closed_at = now() + interval '1 second' WHERE id = $1",
    [earlier],
  )
  const specs: Record<number, FakeSpec> = {
    320: { subIssues: [done(321, 331)] },
  }
  const github = settle(specs)
  const client = createGitHubSpecClient(fakeSpecGraphQL(specs), github.client)
  await settleSpecs({
    db,
    github: {
      ...client,
      // The owner closes the spec while the comment is posted.
      comment: async (repository, number, body) => {
        await client.comment(repository, number, body)
        specs[320] = {
          ...specs[320],
          subIssues: [done(321, 331)],
          state: "CLOSED",
          closedBy: "User",
        }
      },
    },
    log: () => {},
  })

  expect((await getTicketList(db, id))?.specCloseNote).toBe(
    closedOnGitHubNote(320),
  )
})

test("a read that fails after a refusal keeps the refusal on the card", async () => {
  const id = await closedList(340)
  await db.query(
    "UPDATE ticket_lists SET spec_close_state = 'blocked', spec_close_failure = 'denied', spec_close_note = $2 WHERE id = $1",
    [id, permissionMessage(340)],
  )
  await settleSpecs({
    db,
    github: {
      ...createGitHubSpecClient(fakeSpecGraphQL({}), settle({}).client),
      readSpec: () => Promise.reject(new Error("GraphQL answered 502")),
    },
    log: () => {},
  })

  const stored = await getTicketList(db, id)
  expect(stored?.specCloseNote).toBe(permissionMessage(340))
  expect(stored?.specCloseFailure).toBe("denied")
  expect(stored?.specReadFailedAt).toBeInstanceOf(Date)
})
