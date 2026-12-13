import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { readPullStates, writePullStates } from "../db/pull-states"
import { createRun } from "../db/runs"
import { insertWorkspace } from "../db/workspaces"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import {
  createPullStates,
  sweepPullStates,
  type PullReader,
  type PullState,
} from "./pull-states"

let postgres: TestPostgres
let db: Db

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
})

// Risk: each load of the feed reads GitHub, so a feed open on a phone
// spends the rate limit of the GitHub App. A state reads again only when it
// is a minute old, a merged state never, and a failed read keeps the state
// that the feed had. Bug: a number that GitHub does not know stored no
// state, so each load read it again.
test("a pull request state reads GitHub at most once a minute, and a merged state never again", async () => {
  let clock = Date.parse("2026-12-01T08:00:00Z")
  const answers: PullState[] = ["open", "merged"]
  const reads: number[][] = []
  let fail = false
  let slowMs = 0
  const read: PullReader = async (_repository, numbers) => {
    reads.push([...numbers])
    await Bun.sleep(slowMs)
    if (fail) throw new Error("GitHub is down")
    return new Map(
      numbers.map((number) => {
        const state = answers[number - 1]
        return [
          number,
          state === undefined
            ? null
            : { state, mergedAt: null, closedAt: null },
        ]
      }),
    )
  }
  const states = createPullStates({
    db,
    read,
    now: () => new Date(clock),
    log: () => {},
  })
  const pulls = [
    { repository: "octo/app", number: 1 },
    { repository: "octo/app", number: 2 },
    { repository: "octo/app", number: 3 },
  ]
  const shown = async () => [...(await states.states(pulls)).values()]

  // The first load reads all three in one call. Number 3 is not known.
  expect(await shown()).toEqual(["open", "merged"])
  expect(reads).toEqual([[1, 2, 3]])

  // A load in the same minute reads nothing.
  clock += 30_000
  expect(await shown()).toEqual(["open", "merged"])
  expect(reads).toHaveLength(1)

  // A minute on, the merged one does not read again, and a failure keeps
  // the open one open.
  clock += 30_000
  fail = true
  expect(await shown()).toEqual(["open", "merged"])
  expect(reads).toEqual([
    [1, 2, 3],
    [1, 3],
  ])

  // The failed read also waits a minute.
  clock += 30_000
  expect(await shown()).toEqual(["open", "merged"])
  expect(reads).toHaveLength(2)

  // Bug: a second load during a read did not wait for it, so it showed no
  // state. Two loads at once share one read, and both show its state.
  fail = false
  slowMs = 100
  const late = [{ repository: "octo/other", number: 1 }]
  const [first, second] = await Promise.all([
    states.states(late),
    states.states(late),
  ])
  expect([...first.values()]).toEqual(["open"])
  expect([...second.values()]).toEqual(["open"])
  expect(reads).toHaveLength(3)
})

// Bug: "a merged pull request of an agent shows as open". The feed stored
// open, and no one opened the thread again, so the state stayed open.
test("the sweep stores the merge of a pull request that a run opened, and reads a merged one no more", async () => {
  const opened = async (repository: string, pullRequest: number) => {
    const run = await createRun(db, {
      agentId: "builder",
      trigger: { kind: "manual" },
      title: "Build",
      pool: "plan",
    })
    await insertWorkspace(db, {
      runId: run.id,
      volume: `v-${run.id}`,
      branch: "agent/builder/1",
      repository,
      github: { pullRequest, branchHead: null, pushedCommit: null },
    })
  }
  await opened("octo/sweep", 5)
  await opened("octo/sweep", 5)
  await opened("octo/down", 1)
  await writePullStates(
    db,
    [
      {
        repository: "octo/sweep",
        number: 5,
        state: "open",
        mergedAt: null,
        closedAt: null,
      },
    ],
    new Date("2026-12-01T08:00:00Z"),
  )

  const mergedAt = new Date("2026-12-02T09:30:00Z")
  const reads: string[] = []
  const read: PullReader = async (repository, numbers) => {
    reads.push(`${repository} ${numbers.join(",")}`)
    if (repository === "octo/down") throw new Error("GitHub is down")
    return new Map(
      numbers.map((number) => [
        number,
        { state: "merged", mergedAt, closedAt: mergedAt },
      ]),
    )
  }
  const lines: string[] = []
  const sweep = () =>
    sweepPullStates({
      db,
      read,
      now: () => new Date("2026-12-03T00:00:00Z"),
      log: (line) => lines.push(line),
    })

  await sweep()
  expect(reads).toEqual(["octo/down 1", "octo/sweep 5"])
  expect(lines).toEqual([
    "The pull request read of octo/down failed: GitHub is down",
  ])
  const stored = await readPullStates(db, [
    { repository: "octo/sweep", number: 5 },
    { repository: "octo/down", number: 1 },
  ])
  expect(
    stored.map(({ repository, number, state, mergedAt }) => ({
      repository,
      number,
      state,
      mergedAt,
    })),
  ).toEqual([
    { repository: "octo/sweep", number: 5, state: "merged", mergedAt },
  ])

  // A merged one is final. The failed one is read again.
  await sweep()
  expect(reads.slice(2)).toEqual(["octo/down 1"])
})
