// The bug: a router answer starts a run on a model that the proxy refuses,
// or a slow router holds the run (model pick spec 5). A model outside
// runModels, a bad effort and a timeout each give the default of the agent
// at effort high, and each pick writes its row.

import { afterAll, beforeAll, expect, test } from "bun:test"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../testing/postgres"
import { createModelPicker, type RouterCall } from "./router"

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

const agent = {
  id: "builder",
  description: "Builds a ticket.",
  model: "sonnet",
  pool: "plan",
  workspace: { models: ["claude-opus-5-5"] },
  modelPick: { router: "haiku" },
} as unknown as Agent

const reply = (output: unknown): RouterCall => {
  return async () => ({
    output,
    usd: 0.001,
    inputTokens: 900,
    outputTokens: 40,
  })
}

// Never answers, as a hung model call. The picker aborts it.
const hang: RouterCall = ({ signal }) =>
  new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new Error("aborted")))
  })

const task = { text: "Fix the typo in the README.", trigger: "ticket" as const }

test("an allowed answer is the pick, and its alias resolves to the model of runModels", async () => {
  const pick = await createModelPicker({
    db,
    call: reply({ model: "opus", effort: "low", reason: "A small edit." }),
  })(agent, task, "ticket")
  expect(pick).toMatchObject({
    model: "claude-opus-5-5",
    effort: "low",
    reason: "A small edit.",
    fallback: false,
  })
})

test.each([
  [
    "a model outside runModels",
    reply({ model: "claude-fable-5-2", effort: "low", reason: "Hard." }),
  ],
  ["a bad effort", reply({ model: "opus", effort: "huge", reason: "Hard." })],
  ["a timeout", hang],
])("%s gives the default at effort high, and stores it", async (_, call) => {
  const pick = await createModelPicker({ db, call, timeoutMs: 50 })(
    agent,
    task,
    "first_stream",
  )
  expect(pick).toMatchObject({
    model: "claude-sonnet-5-5",
    effort: "high",
    fallback: true,
  })
  const rows = await db.query<{ model: string; fallback: boolean }>(
    "SELECT model, fallback FROM model_picks WHERE id = $1",
    [pick.id],
  )
  expect(rows).toEqual([{ model: "claude-sonnet-5-5", fallback: true }])
})
