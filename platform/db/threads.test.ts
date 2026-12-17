import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../../platform/testing/postgres"
import { insertBlockedAttempts } from "./blocked-attempts"
import { dismissHandoff } from "./handoffs"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { createRun, moveRun, type RunRecord } from "./runs"
import {
  facetThreads,
  groupThreads,
  listThreads,
  markThreadSeen,
  settleThread,
  sidebarThreads,
  snoozeThread,
  threadSections,
  wakeThread,
  type ThreadCursor,
  type ThreadFilters,
  type ThreadQuery,
  type ThreadSection,
} from "./threads"

let postgres: TestPostgres
let db: Db
let agentCounter = 0

function freshAgent(): string {
  agentCounter += 1
  return `thread-agent-${agentCounter}`
}

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

const base = Date.parse("2026-12-01T08:00:00Z")

/** A run of a thread, created `minute` minutes after the base time. */
async function runAt(
  agentId: string,
  minute: number,
  state: RunRecord["state"],
  thread?: RunRecord,
): Promise<RunRecord> {
  const created = await createRun(db, {
    agentId,
    trigger: { kind: thread ? "followup" : "manual" },
    input: null,
    title: thread ? "A follow-up" : `Thread at ${minute}`,
    pool: "api",
    ...(thread ? { chain: thread.chain, continues: thread.id } : {}),
  })
  const at = new Date(base + minute * 60_000).toISOString()
  const ended = new Date(base + (minute + 1) * 60_000).toISOString()
  const done = ["succeeded", "failed", "cancelled"].includes(state)
  await db.query(
    `UPDATE runs SET state = $2, created_at = $3, started_at = $3, ended_at = $4,
       failure_message = $5
     WHERE id = $1`,
    [
      created.id,
      state,
      at,
      done ? ended : null,
      state === "failed" ? "The run failed." : null,
    ],
  )
  return created
}

describe("listThreads", () => {
  test("pages by thread, so a thread with many runs shows once with its newest state", async () => {
    const agentId = freshAgent()
    // The first thread gets a follow-up after the other two start, so its
    // newest activity is the newest of all.
    const long = await runAt(agentId, 0, "failed")
    await runAt(agentId, 1, "succeeded", long)
    const middle = await runAt(agentId, 2, "succeeded")
    const short = await runAt(agentId, 3, "failed")
    await runAt(agentId, 10, "succeeded", long)

    const seen: { chain: string; runs: number }[] = []
    let before: ThreadCursor | undefined
    do {
      const page = await listThreads(db, {
        filters: { agent: { values: [agentId], not: false } },
        limit: 1,
        ...(before ? { before } : {}),
      })
      seen.push(...page.threads.map(({ chain, runs }) => ({ chain, runs })))
      before = page.nextCursor ?? undefined
    } while (before !== undefined)

    expect(seen).toEqual([
      { chain: long.id, runs: 3 },
      { chain: short.id, runs: 1 },
      { chain: middle.id, runs: 1 },
    ])
    const groups = await groupThreads(db, {
      groupBy: "status",
      filters: { agent: { values: [agentId], not: false } },
    })
    // The first run of the long thread failed, but its newest run passed.
    // The short thread failed and the owner never opened it.
    expect(groups.map(({ key, threads }) => [key, threads])).toEqual([
      ["needs-you", 1],
      ["succeeded", 2],
    ])
    // Bug: the day key binds the zone as a parameter, and the grouped query
    // failed in Postgres.
    const days = await groupThreads(db, {
      groupBy: "day",
      timeZone: "Pacific/Honolulu",
      filters: { agent: { values: [agentId], not: false } },
    })
    expect(days.map(({ key, threads }) => [key, threads])).toEqual([
      ["2026-11-30", 3],
    ])
  })
})

describe("needs you", () => {
  test("a failed thread needs the owner until the owner opens it, and a new failure needs the owner again", async () => {
    const agentId = freshAgent()
    const thread = await runAt(agentId, 0, "failed")
    const filters = { agent: { values: [agentId], not: false } }
    const needsYou = async () =>
      (await listThreads(db, { filters, view: "needs-you" })).threads.map(
        (row) => row.chain,
      )
    const needsYouCount = async () =>
      (await groupThreads(db, { filters, groupBy: "status" })).find(
        (group) => group.key === "needs-you",
      )?.threads ?? 0

    expect(await needsYou()).toEqual([thread.id])
    expect(await needsYouCount()).toBe(1)

    // The owner opens the thread after the failure.
    expect(
      await markThreadSeen(db, thread.chain, new Date(base + 5 * 60_000)),
    ).toBe(true)
    expect(await needsYou()).toEqual([])
    expect(await needsYouCount()).toBe(0)

    // A follow-up fails after that open.
    await runAt(agentId, 10, "failed", thread)
    expect(await needsYou()).toEqual([thread.id])
  })

  test("an open handoff offer makes its thread need the owner", async () => {
    const agentId = freshAgent()
    const filters = { agent: { values: [agentId], not: false } }
    const needsYou = async () =>
      (await listThreads(db, { filters, view: "needs-you" })).threads.map(
        (row) => row.chain,
      )
    // The offers end now, so they are not old. A thread whose offer the
    // owner dismissed, and one whose offer a run took, need no one.
    const offerIn = async (minute: number): Promise<RunRecord> => {
      const thread = await runAt(agentId, minute, "succeeded")
      await db.query(
        `UPDATE runs SET handoff_task = 'Fix the flaky test', ended_at = now()
         WHERE id = $1`,
        [thread.id],
      )
      return thread
    }
    const open = await offerIn(0)
    const dismissed = await offerIn(1)
    await dismissHandoff(db, dismissed.id)
    const taken = await offerIn(2)
    await createRun(db, {
      agentId: freshAgent(),
      trigger: { kind: "manual" },
      input: null,
      title: "The handoff",
      pool: "api",
      handoffFrom: taken.id,
    })
    // An offer of an earlier run counts, so a follow-up keeps the need.
    await runAt(agentId, 3, "succeeded", open)

    expect(await needsYou()).toEqual([open.id])
    // Bug: the facets group by the status, and a bound offer age failed the
    // grouped query in Postgres.
    const facets = await facetThreads(db, "needs-you")
    expect(
      facets.filter((row) => row.agentId === agentId).map((row) => row.status),
    ).toEqual(["needs-you"])
    await dismissHandoff(db, open.id)
    expect(await needsYou()).toEqual([])
  })
})

describe("the need of a thread", () => {
  // Bug: a thread with an open offer and a failed newer run shows the wrong
  // state word. The sidebar put the offer first, so it read "Offer" while
  // the newest run had failed.
  test("the newest run gives the word: a failure after an offer reads Failed, then Offer once the owner opens it", async () => {
    const agentId = freshAgent()
    const filters = { agent: { values: [agentId], not: false } }
    const needOf = async () => {
      const { threads } = await listThreads(db, { filters, view: "needs-you" })
      return threads.map((row) => ({
        chain: row.chain,
        kind: row.need?.kind,
        offer: row.need?.offer?.runId,
      }))
    }
    // The offer ends now, so it is not old. The follow-up fails after it.
    const thread = await runAt(agentId, 0, "succeeded")
    await db.query(
      `UPDATE runs SET handoff_task = 'Fix the flaky test',
         ended_at = now() - interval '2 minutes'
       WHERE id = $1`,
      [thread.id],
    )
    const failed = await runAt(agentId, 1, "failed", thread)
    await db.query(`UPDATE runs SET ended_at = now() WHERE id = $1`, [
      failed.id,
    ])

    expect(await needOf()).toEqual([
      { chain: thread.chain, kind: "failed", offer: undefined },
    ])

    // The owner opens the thread: the failure clears and the offer stays.
    await markThreadSeen(db, thread.chain, new Date(Date.now() + 60_000))
    expect(await needOf()).toEqual([
      { chain: thread.chain, kind: "offer", offer: thread.id },
    ])
  })
})

describe("a new refused host", () => {
  // Bug: each run that the sandbox refuses a known host makes one more
  // Needs you item, so the owner hears about the same host again and again.
  test("only the first run refused a host needs the owner, and opening it clears it", async () => {
    const agentId = freshAgent()
    const filters = { agent: { values: [agentId], not: false } }
    const host = `${agentId}.example.com:443`
    const needs = async () => {
      const { threads } = await listThreads(db, { filters, view: "needs-you" })
      return threads.map((row) => ({ chain: row.chain, host: row.need?.host }))
    }
    const refuse = (run: RunRecord) =>
      insertBlockedAttempts(db, { runId: run.id, agentId }, [
        {
          kind: "network_refused",
          subject: host,
          detail: "route_not_found",
          toolUseId: null,
        },
      ])
    const first = await runAt(agentId, 0, "succeeded")
    await refuse(first)
    const second = await runAt(agentId, 1, "succeeded")
    await refuse(second)

    expect(await needs()).toEqual([
      { chain: first.chain, host: { runId: first.id, name: host } },
    ])

    await markThreadSeen(db, first.chain, new Date(Date.now() + 60_000))
    expect(await needs()).toEqual([])
  })
})

describe("the place of a thread", () => {
  // Bug: a webhook run whose `select` named a pull request shows no branch
  // in its row. The branch of its workspace won, so the row showed the work
  // branch and lost the pull request that the select named.
  test("a pull request that a webhook select named wins over the branch of the workspace", async () => {
    const agentId = freshAgent()
    const created = await createRun(db, {
      agentId,
      trigger: { kind: "webhook" },
      input: null,
      title: "A failed check",
      pool: "api",
      subject: { repository: "example-org/widgets", pullRequest: 7 },
    })
    await db.query(
      `INSERT INTO workspaces (run_id, volume, branch, repository)
       VALUES ($1, 'volume-1', 'agents/run-1', 'example-org/widgets')`,
      [created.id],
    )
    const { threads } = await listThreads(db, {
      filters: { agent: { values: [agentId], not: false } },
    })
    expect(threads.map((row) => row.where)).toEqual([
      {
        kind: "repository",
        repository: "example-org/widgets",
        branch: null,
        pullRequest: 7,
      },
    ])
  })
})

describe("filters and groups", () => {
  // Bug: with the status groups, "Load older runs" skipped or repeated a
  // thread at the edge of a page, or a group count did not match its rows.
  test("pages of a grouped, filtered feed visit each thread once, in group order, and match the group counts", async () => {
    const one = freshAgent()
    const two = freshAgent()
    const other = freshAgent()
    const passedOld = await runAt(one, 0, "succeeded")
    const failed = await runAt(two, 1, "failed")
    await markThreadSeen(db, failed.chain, new Date(base + 60 * 60_000))
    const passedNew = await runAt(two, 2, "succeeded")
    const running = await runAt(one, 3, "running")
    const waiting = await runAt(one, 4, "waiting")
    const cancelled = await runAt(two, 5, "cancelled")
    // A thread of an agent that the filter leaves out.
    await runAt(other, 6, "waiting")

    for (const order of ["newest", "oldest"] as const) {
      const query: ThreadQuery = {
        groupBy: "status",
        order,
        // Every agent but `other`. The status filter leaves out cancelled.
        filters: {
          agent: { values: [other], not: true },
          status: { values: ["cancelled"], not: true },
        },
      }
      const seen: { chain: string; group: string }[] = []
      let before: ThreadCursor | undefined
      do {
        const page = await listThreads(db, {
          ...query,
          limit: 1,
          ...(before ? { before } : {}),
        })
        seen.push(...page.threads.map(({ chain, group }) => ({ chain, group })))
        before = page.nextCursor ?? undefined
      } while (before !== undefined)
      const ours = [passedOld, failed, passedNew, running, waiting, cancelled]
      const chains = new Set(ours.map((thread) => thread.chain))
      // Each test of the file adds threads, so the threads of this test are
      // picked out of the pages.
      const picked = seen.filter((row) => chains.has(row.chain))
      const passed =
        order === "newest" ? [passedNew, passedOld] : [passedOld, passedNew]
      expect(picked.map((row) => row.chain)).toEqual([
        waiting.chain,
        running.chain,
        failed.chain,
        ...passed.map((thread) => thread.chain),
      ])
      expect(new Set(seen.map((row) => row.chain)).size).toBe(seen.length)

      const groups = await groupThreads(db, {
        ...query,
        filters: {
          ...query.filters,
          agent: { values: [one, two], not: false },
        },
      })
      expect(groups.map(({ key, threads }) => [key, threads])).toEqual([
        ["needs-you", 1],
        ["running", 1],
        ["failed", 1],
        ["succeeded", 2],
      ])
    }
  })
})

describe("the sections of the sidebar", () => {
  const inAnHour = () => new Date(Date.now() + 3_600_000)

  /** The section of each thread, as each read of the sidebar gives it. */
  async function sectionsOf(filters: ThreadFilters) {
    const sidebar = await sidebarThreads(db, filters)
    const rows = new Map<string, ThreadSection[]>()
    const add = (chain: string, section: ThreadSection) =>
      rows.set(chain, [...(rows.get(chain) ?? []), section])
    for (const row of sidebar.open) add(row.chain, row.section)
    // The settled pages, one row at a time, from the start.
    let before: ThreadCursor | undefined
    do {
      const page = await listThreads(db, {
        filters,
        groupBy: "none",
        sections: ["settled"],
        limit: 1,
        ...(before ? { before } : {}),
      })
      for (const row of page.threads) add(row.chain, row.section)
      before = page.nextCursor ?? undefined
    } while (before !== undefined)
    return { rows, sidebar }
  }

  // Bug: a snoozed thread still shows under Needs you, and the count of the
  // swap row still counts it.
  test("a snoozed thread leaves Needs you and its count until the snooze ends, the owner wakes it, or a new run starts", async () => {
    const agentId = freshAgent()
    const filters = { agent: { values: [agentId], not: false } }
    const needsYou = async () => {
      const { open, totals } = await sidebarThreads(db, filters)
      return {
        rows: open
          .filter((row) => row.section === "needs-you")
          .map((row) => row.chain),
        count: totals["needs-you"],
        snoozed: totals.snoozed,
      }
    }
    const thread = await runAt(agentId, 0, "waiting")
    expect(await needsYou()).toEqual({
      rows: [thread.chain],
      count: 1,
      snoozed: 0,
    })

    await snoozeThread(db, thread.chain, inAnHour())
    expect(await needsYou()).toEqual({ rows: [], count: 0, snoozed: 1 })

    // The snooze ends by itself.
    await db.query(
      `UPDATE threads SET snoozed_until = now() - interval '1 second' WHERE chain = $1`,
      [thread.chain],
    )
    expect(await needsYou()).toEqual({
      rows: [thread.chain],
      count: 1,
      snoozed: 0,
    })

    // The owner wakes it.
    await snoozeThread(db, thread.chain, inAnHour())
    await wakeThread(db, thread.chain)
    expect((await needsYou()).count).toBe(1)

    // A new run of the thread ends the snooze (decision 5): it fails, and
    // the thread needs the owner at once.
    await snoozeThread(db, thread.chain, inAnHour())
    await db.query(`UPDATE runs SET state = 'succeeded' WHERE id = $1`, [
      thread.id,
    ])
    await runAt(agentId, 1, "failed", thread)
    expect(await needsYou()).toEqual({
      rows: [thread.chain],
      count: 1,
      snoozed: 0,
    })

    // A run that resumes after the owner answered ends the snooze too: its
    // thread is Working again, and the snooze does not wait for its next stop.
    // Bug: a resumed run keeps its snooze, so a new question hides under
    // Snoozed.
    const asks = await runAt(agentId, 2, "waiting", thread)
    await snoozeThread(db, thread.chain, inAnHour())
    await moveRun(db, asks.id, "running")
    await db.query(`UPDATE runs SET state = 'waiting' WHERE id = $1`, [asks.id])
    expect(await needsYou()).toEqual({
      rows: [thread.chain],
      count: 1,
      snoozed: 0,
    })
    await db.query(
      `UPDATE runs SET state = 'succeeded', ended_at = now() WHERE id = $1`,
      [asks.id],
    )

    // A retry starts its own thread, and it ends the snooze of the thread
    // that it retries too.
    await snoozeThread(db, thread.chain, inAnHour())
    await createRun(db, {
      agentId,
      trigger: { kind: "retry" },
      input: null,
      title: "A retry",
      pool: "api",
      retryOf: thread.id,
    })
    expect((await sidebarThreads(db, filters)).totals.snoozed).toBe(0)
  })

  // Bug: a thread shows in two sections, or in none, or the sidebar and the
  // count disagree. Each read must give each thread the section of the one
  // rule, in each state of its newest run, with and without a snooze.
  test("each thread is in exactly one section, and the rows, the pages and the totals agree", async () => {
    const agentId = freshAgent()
    const filters = { agent: { values: [agentId], not: false } }
    const states = [
      ["queued", "working", "working"],
      ["running", "working", "working"],
      ["waiting", "needs-you", "snoozed"],
      ["failed", "needs-you", "snoozed"],
      ["failed seen", "settled", "snoozed"],
      ["offer", "needs-you", "snoozed"],
      ["succeeded", "settled", "snoozed"],
      ["cancelled", "settled", "snoozed"],
    ] as const
    const expected = new Map<string, ThreadSection>()
    let minute = 0
    for (const [state, plain, snoozed] of states) {
      for (const snooze of [false, true]) {
        minute += 1
        const runState =
          state === "failed seen"
            ? "failed"
            : state === "offer"
              ? "succeeded"
              : state
        const thread = await runAt(agentId, minute, runState)
        if (state === "offer") {
          await db.query(
            `UPDATE runs SET handoff_task = 'Fix it', ended_at = now() WHERE id = $1`,
            [thread.id],
          )
        }
        if (state === "failed" || state === "failed seen") {
          await db.query(`UPDATE runs SET ended_at = now() WHERE id = $1`, [
            thread.id,
          ])
        }
        if (state === "failed seen") {
          await markThreadSeen(db, thread.chain, new Date(Date.now() + 60_000))
        }
        if (snooze) await snoozeThread(db, thread.chain, inAnHour())
        expected.set(thread.chain, snooze ? snoozed : plain)
      }
    }

    const { rows, sidebar } = await sectionsOf(filters)
    // One section for each thread, and the one of the rule.
    expect(Object.fromEntries(rows)).toEqual(
      Object.fromEntries(
        [...expected].map(([chain, section]) => [chain, [section]]),
      ),
    )
    // The totals count the same threads as the rows.
    const counted = Object.fromEntries(
      threadSections.map((section) => [
        section,
        [...expected.values()].filter((value) => value === section).length,
      ]),
    )
    expect(sidebar.totals).toEqual(counted as typeof sidebar.totals)
    // The Needs you view of the threads page, its count and the flag of each
    // row give the same threads as the sidebar. Bug: a snoozed thread still
    // shows in the Needs you view of the threads page.
    const view = await listThreads(db, { filters, view: "needs-you" })
    const needs = [...expected]
      .filter(([, section]) => section === "needs-you")
      .map(([chain]) => chain)
      .toSorted()
    expect(view.threads.map((row) => row.chain).toSorted()).toEqual(needs)
    const [viewGroup] = await groupThreads(db, { filters, view: "needs-you" })
    expect(viewGroup?.threads).toBe(needs.length)
    const all = await listThreads(db, { filters, limit: 50 })
    expect(
      all.threads
        .filter((row) => row.needsYou)
        .map((row) => row.chain)
        .toSorted(),
    ).toEqual(needs)

    // A settle moves a failure and an offer to Settled, and an answer stays.
    for (const [chain, section] of expected) {
      if (section !== "needs-you") continue
      const result = await settleThread(db, chain)
      const waiting = sidebar.open.find((row) => row.chain === chain)
      expect(result).toBe(
        waiting?.need?.kind === "answer" ? "answer" : "settled",
      )
      if (result === "settled") expected.set(chain, "settled")
    }
    const after = await sectionsOf(filters)
    expect(Object.fromEntries(after.rows)).toEqual(
      Object.fromEntries(
        [...expected].map(([chain, section]) => [chain, [section]]),
      ),
    )
    expect(after.sidebar.totals["needs-you"]).toBe(1)
  })
})
