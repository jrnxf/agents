import { afterAll, beforeAll, expect, test } from "bun:test"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { migrate } from "./migrate"
import { readOutcomes } from "./outcomes"
import { createDb, type Db } from "./pool"
import { writePullStates } from "./pull-states"
import { createRun } from "./runs"
import { insertWorkspace } from "./workspaces"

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

const start = Date.parse("2026-12-01T08:00:00Z")
const minute = 60_000
const at = (minutes: number) => new Date(start + minutes * minute)
const window = { from: at(-60), to: at(24 * 60) }

/** An ended run of the agent, with its times in minutes from `start`. */
async function endedRun(
  agentId: string,
  times: { created: number; started: number; ended: number; workedMs?: number },
  extra: { costUsd?: number; handoffTask?: string; handoffFrom?: string } = {},
): Promise<string> {
  const { id } = await createRun(db, {
    agentId,
    trigger: { kind: "manual" },
    title: "Work",
    pool: "plan",
  })
  await db.pool.query(
    `UPDATE runs SET state = 'succeeded', created_at = $2, started_at = $3,
       ended_at = $4, running_ms = $5, cost_usd = $6, handoff_task = $7,
       handoff_from = $8
     WHERE id = $1`,
    [
      id,
      at(times.created),
      at(times.started),
      at(times.ended),
      times.workedMs ?? 0,
      extra.costUsd ?? 0,
      extra.handoffTask ?? null,
      extra.handoffFrom ?? null,
    ],
  )
  return id
}

/** One approval of a wait, with its times in minutes from `start`. */
async function approval(
  runId: string,
  wait: number,
  kind: "call" | "rerun" | "budget",
  created: number,
  answered: number | null,
): Promise<void> {
  await db.pool.query(
    `INSERT INTO approvals (run_id, wait, position, tool_name, tool_use_id,
       input, match_key, question, effect, fields, kind, state, created_at,
       answered_at)
     VALUES ($1, $2,
       (SELECT count(*) + 1 FROM approvals WHERE run_id = $1 AND wait = $2),
       'pr.open', gen_random_uuid()::text, '{}', gen_random_uuid()::text, 'Open?', 'Opens', '[]',
       $3, $4, $5, $6)`,
    [
      runId,
      wait,
      kind,
      answered === null ? "pending" : "approved",
      at(created),
      answered === null ? null : at(answered),
    ],
  )
}

// Bug: "two approvals of one wait count the wait twice". The approvals of
// one wait overlap, so a sum over approvals counts the wait once for each.
test("a wait counts once, from its first card to its last answer, and the service approval holds no wait", async () => {
  const id = await endedRun("waiter", {
    created: 0,
    started: 0,
    ended: 100,
    workedMs: 10 * minute,
  })
  // Wait 1: two cards for the owner, 5m to 55m.
  await approval(id, 1, "call", 5, 50)
  await approval(id, 1, "call", 6, 55)
  // The approval that the service gives by itself, stored and answered at
  // once at the end of wait 1. It must not pull the wait back to 1m.
  await db.pool.query(
    `INSERT INTO approvals (run_id, wait, position, tool_name, tool_use_id,
       input, match_key, question, effect, fields, state, created_at,
       answered_at)
     VALUES ($1, 1, 3, 'pr.open', 'self', '{}', 'self', 'Open?', 'Opens', '[]',
       'approved', $2, $2)`,
    [id, at(1)],
  )
  // Wait 2: the budget, 60m to 80m.
  await approval(id, 2, "budget", 60, 80)

  const outcomes = (await readOutcomes(db, window, at(200))).get("waiter")
  expect(outcomes?.time).toEqual({
    queuedMs: 0,
    workedMs: 10 * minute,
    waitedOnOwnerMs: 50 * minute,
    waitedOnBudgetMs: 20 * minute,
    otherMs: 20 * minute,
  })
})

// Bug: "a pull request that 4 runs of one thread touched counts as 4 pull
// requests". Each run of a thread copies the pull request of its workspace.
test("a pull request counts once for the runs that touched it, and the cost divides by merged pull requests", async () => {
  for (let index = 0; index < 4; index += 1) {
    const id = await endedRun(
      "threader",
      { created: index, started: index, ended: index + 1 },
      { costUsd: 1.5 },
    )
    await insertWorkspace(db, {
      runId: id,
      volume: `v-${id}`,
      branch: "agent/threader/1",
      repository: "octo/app",
      github: { pullRequest: 7, branchHead: null, pushedCommit: null },
    })
  }
  const other = await endedRun("threader", {
    created: 9,
    started: 9,
    ended: 10,
  })
  await insertWorkspace(db, {
    runId: other,
    volume: `v-${other}`,
    branch: "agent/threader/2",
    repository: "octo/app",
    github: { pullRequest: 8, branchHead: null, pushedCommit: null },
  })
  await writePullStates(
    db,
    [
      {
        repository: "octo/app",
        number: 7,
        state: "merged",
        mergedAt: at(30),
        closedAt: at(30),
      },
    ],
    at(31),
  )

  const outcomes = (await readOutcomes(db, window, at(200))).get("threader")
  expect(outcomes?.pullRequests).toEqual({
    merged: 1,
    closed: 0,
    open: 0,
    unknown: 1,
  })
  expect(outcomes?.costUsd).toBe(6)
  expect(outcomes?.usdPerMergedPullRequest).toBe(6)
})

// Bug: "a retried handoff counts as 2 taken handoffs". A retry keeps
// `handoff_from`, so a count of started runs counts the source twice.
test("a taken handoff counts its source run once, also after a retry", async () => {
  const taken = await endedRun(
    "offerer",
    { created: 0, started: 0, ended: 1 },
    { handoffTask: "Fix the flaky test" },
  )
  await endedRun(
    "offerer",
    { created: 2, started: 2, ended: 3 },
    { handoffTask: "Upgrade the dependency" },
  )
  await endedRun(
    "fixer",
    { created: 4, started: 4, ended: 5 },
    { handoffFrom: taken },
  )
  await endedRun(
    "fixer",
    { created: 6, started: 6, ended: 7 },
    { handoffFrom: taken },
  )

  const outcomes = await readOutcomes(db, window, at(200))
  expect(outcomes.get("offerer")?.handoffs).toEqual({ offered: 2, taken: 1 })
  expect(outcomes.get("fixer")?.handoffs).toEqual({ offered: 0, taken: 0 })
})
