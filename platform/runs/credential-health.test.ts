// The pause store of the credential health spec (4.2), against a real
// Postgres: the unique index and the start of the service are the facts.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun } from "../db/runs"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { createCredentialHealth } from "./credential-health"

import type { FailureCause } from "./failure-cause"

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

const refused: FailureCause = {
  layer: "model_api",
  status: 401,
  errorType: "authentication_error",
  upstreamRequestId: "req_upstream",
  requestId: "request-1",
  limits: [],
}

async function planRun(): Promise<string> {
  const run = await createRun(db, {
    agentId: "ci-triage",
    trigger: { kind: "manual" },
    title: "Triage",
    pool: "plan",
  })
  return run.id
}

test("two runs that get a 401 at the same time open two pauses", async () => {
  const [first, second] = [await planRun(), await planRun()]
  // Two services, as after a restart that overlaps: each has its own memory.
  const one = createCredentialHealth({ db, credentials: {} })
  const two = createCredentialHealth({ db, credentials: {} })
  const opened = await Promise.all([
    one.pause("plan", { runId: first, cause: refused }),
    two.pause("plan", { runId: second, cause: refused }),
  ])
  // One pause opens, so one push goes out.
  expect(opened.toSorted()).toEqual([false, true])
  const rows = await db.query<{ run_id: string; status: number }>(
    "SELECT run_id, status FROM credential_pauses WHERE resumed_at IS NULL AND pool = 'plan'",
  )
  expect(rows).toHaveLength(1)
  expect(rows[0]?.status).toBe(401)
  // Both see the pool paused, and the api pool runs on.
  expect(one.paused("plan")?.id).toBe(two.paused("plan")?.id)
  expect(one.paused("api")).toBeNull()

  // A restart keeps the pause: only the resume check ends it.
  const restarted = createCredentialHealth({ db, credentials: {} })
  expect(restarted.paused("plan")).toBeNull()
  await restarted.recover()
  expect(restarted.paused("plan")?.runId).toBe(rows[0]?.run_id ?? "")
})
