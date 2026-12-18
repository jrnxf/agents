import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { appendEvent, createRun } from "../db/runs"
import { runCheckOf } from "./check"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { CheckEvent } from "@jrnxf/agents/chat/protocol"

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

const failed = (source: CheckEvent["source"]) => ({
  toolUseId: "call",
  source,
  passed: false,
  steps: [
    {
      name: "tests",
      state: "fail" as const,
      durationMs: 1000,
      exitCode: 1,
      peakBytes: null,
    },
  ],
})

// Bug: a run whose check can never pass calls pr.open again and again, and
// spends its whole budget. A restart of the service must not reset the count.
test("the third failed gate of pr.open ends the run, also after a restart", async () => {
  const { id } = await createRun(db, {
    agentId: "coder",
    trigger: { kind: "manual" },
    title: "Fix",
    pool: "api",
  })
  // Two refusals before a restart, and a failed check.run, which counts not.
  for (const [seq, source] of (
    ["pr.open", "check.run", "pr.open"] as const
  ).entries()) {
    await appendEvent(db, id, {
      type: "check",
      seq: seq + 1,
      ...failed(source),
    })
  }
  const ended: string[] = []
  const check = runCheckOf(
    {
      db,
      sandbox: { memory: () => Promise.reject(new Error("Not used.")) },
      streamLine: () => {},
      end: (message) => ended.push(message),
    },
    id,
    { check: [{ name: "tests", run: ["bun", "test"] }], checkFiles: [] },
  )
  if (check === undefined) throw new Error("The run has no check.")
  expect(await check.refusals()).toBe(2)
  await check.record(failed("check.run"))
  expect(ended).toEqual([])
  await check.record(failed("pr.open"))
  expect(ended).toEqual(["The check of the repository failed 3 times"])
})

// Bug: a run that a restart took up after its third refusal got a deny at
// each pr.open call, and went on until its budget ran out.
test("a run with 3 refusals in its log ends at its next gate", async () => {
  const { id } = await createRun(db, {
    agentId: "coder",
    trigger: { kind: "manual" },
    title: "Fix",
    pool: "api",
  })
  for (const seq of [1, 2, 3]) {
    await appendEvent(db, id, { type: "check", seq, ...failed("pr.open") })
  }
  const ended: string[] = []
  const check = runCheckOf(
    {
      db,
      sandbox: { memory: () => Promise.reject(new Error("Not used.")) },
      streamLine: () => {},
      end: (message) => ended.push(message),
    },
    id,
    { check: [{ name: "tests", run: ["bun", "test"] }], checkFiles: [] },
  )
  if (check === undefined) throw new Error("The run has no check.")
  expect(await check.refusals()).toBe(3)
  expect(ended).toEqual(["The check of the repository failed 3 times"])
})
