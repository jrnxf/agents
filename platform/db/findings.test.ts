import { afterAll, beforeAll, expect, test } from "bun:test"

import { checkFindingReport, type FindingReport } from "../findings/check"
import { getFinding, reportFinding, updateFinding } from "./findings"
import { migrate } from "./migrate"
import { createDb, type Db } from "./pool"
import { createRun } from "./runs"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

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

async function newRunId(agentId = "ci-triage"): Promise<string> {
  const created = await createRun(db, {
    agentId,
    trigger: { kind: "manual" },
    title: "Triage",
    pool: "api",
  })
  return created.id
}

function flake(signature: string, extra: Partial<FindingReport> = {}) {
  return checkFindingReport({
    kind: "flake",
    repository: "example/shop",
    signature,
    title: "A flaky test",
    ...extra,
  })
}

test("two runs that see the same fact at one time make two findings", async () => {
  // A finding with no repository has a null in its key: a plain unique
  // index would let both inserts in.
  const report = flake("cart.test.ts  >  adds an item", { repository: null })
  const runIds = await Promise.all(Array.from({ length: 5 }, () => newRunId()))
  const reported = await Promise.all(
    runIds.map((runId) =>
      reportFinding(db, { runId, agentId: "ci-triage", report }),
    ),
  )

  const ids = new Set(reported.map((one) => one.finding.id))
  expect(ids.size).toBe(1)
  expect(reported.map((one) => one.sighting.outcome).toSorted()).toEqual([
    "new",
    "repeat",
    "repeat",
    "repeat",
    "repeat",
  ])
  const [id] = ids
  const stored = await getFinding(db, id ?? "")
  expect(stored?.finding).toMatchObject({
    count: 5,
    signature: "cart.test.ts > adds an item",
  })
  expect(stored?.sightings).toHaveLength(5)
})

test("a replayed report counts twice", async () => {
  const runId = await newRunId()
  const report = flake("checkout.test.ts > pays")
  const first = await reportFinding(db, { runId, agentId: "ci-triage", report })
  const replay = await reportFinding(db, {
    runId,
    agentId: "ci-triage",
    report: flake("checkout.test.ts > pays", { detail: "Seen again" }),
  })

  expect(replay.replayed).toBe(true)
  expect(replay.sighting).toEqual(first.sighting)
  const stored = await getFinding(db, first.finding.id)
  expect(stored?.finding.count).toBe(1)
  expect(stored?.sightings).toEqual([first.sighting])
})

test("a fixed finding that comes back stays fixed", async () => {
  const report = flake("orders.test.ts > ships")
  const first = await reportFinding(db, {
    runId: await newRunId(),
    agentId: "ci-triage",
    report,
  })
  await updateFinding(db, first.finding.id, {
    state: "fixed",
    link: "https://github.com/example/shop/pull/7",
  })

  const comeback = await newRunId()
  const again = await reportFinding(db, {
    runId: comeback,
    agentId: "ci-triage",
    report,
  })

  expect(again.sighting.outcome).toBe("reopened")
  const [run] = await db.query<{ number: number }>(
    "SELECT number FROM runs WHERE id = $1",
    [comeback],
  )
  expect(again.finding).toMatchObject({
    state: "open",
    count: 2,
    reopenedCount: 1,
    link: null,
    stateNote: `Came back in run #${run?.number}`,
  })
})
