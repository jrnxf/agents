import { afterAll, beforeAll, expect, test } from "bun:test"

import { getFinding } from "../db/findings"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun, type RunRecord } from "../db/runs"
import { ToolError, type ToolContext } from "../define"
import { createRunFindings } from "../findings/run-findings"
import { findings } from "./findings"
import { memoryStore } from "./kv"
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

function startRun(agentId: string): Promise<RunRecord> {
  return createRun(db, {
    agentId,
    trigger: { kind: "manual", detail: null },
    title: "Triage",
    pool: "api",
  })
}

/** The context as the executor binds it: the run and its own agent. */
function contextOf(run: RunRecord, callId: string): ToolContext {
  return {
    run: { id: run.id, number: run.number },
    agent: { id: run.agentId },
    toolCall: { id: callId },
    store: memoryStore(),
    findings: createRunFindings(db, { runId: run.id, agentId: run.agentId }),
  }
}

/** A call of the tool as the ledger makes it: the input parsed first. */
async function report(run: RunRecord, callId: string, raw: unknown) {
  return findings.report.handler(
    findings.report.input.parse(raw),
    contextOf(run, callId),
  )
}

const flake = {
  kind: "flake",
  repository: "example/shop",
  signature: "cart.test.ts > adds an item",
  title: "cart.test.ts fails at random",
}

test("an agent reports a finding for another agent's run", async () => {
  // The input has no field for a run or an agent, so a call cannot name one.
  for (const field of ["runId", "agentId"]) {
    expect(
      findings.report.input.safeParse({ ...flake, [field]: "other" }).success,
    ).toBe(false)
  }
  const triage = await startRun("ci-triage")
  const other = await startRun("deploy-agent")
  const first = await report(triage, "toolu_01", flake)
  expect(first).toMatchObject({ outcome: "new", count: 1 })

  const found = await getFinding(db, first.id)
  expect(
    found?.sightings.map(({ runId, agentId }) => ({ runId, agentId })),
  ).toEqual([{ runId: triage.id, agentId: "ci-triage" }])

  // The reconcile of the call finds the sighting of its own run only.
  const input = findings.report.input.parse(flake)
  expect(
    await findings.report.reconcile?.({
      ...contextOf(triage, "toolu_01"),
      input,
    }),
  ).toEqual(first)
  expect(
    await findings.report.reconcile?.({
      ...contextOf(other, "toolu_01"),
      input,
    }),
  ).toBeNull()
})

test("a refused report fails the run instead of telling the model", async () => {
  // A ToolError goes back to the model. Any other throw fails the run.
  const run = await startRun("ci-triage")
  const refused = report(run, "toolu_bad", { ...flake, kind: "Flake Test" })
  await expect(refused).rejects.toBeInstanceOf(ToolError)
  await expect(refused).rejects.toThrow("is not kebab-case")
})
