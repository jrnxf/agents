// The skill list of a live run (interactive session spec 5.4): the menu of
// the composer and the slash rule of each steer must use one list.

import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test"

import { defineAgent, manual } from "@/platform/define"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { fakeMirrors } from "@/tests/support/mirrors"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { createRun } from "../db/runs"
import { insertWorkspace } from "../db/workspaces"
import type { Mirrors } from "../repo/mirror"
import { createSkillLists } from "./skills"

const agent = defineAgent({
  id: "skills-chat",
  description: "A chat agent with a workspace.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manual()],
  tools: [],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 6 },
  title: () => "Skills",
  prompt: ({ input }) => String(input ?? ""),
  workspace: { repository: "example/repo", image: "agents-sandbox:2" },
})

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

// Bug: after a short mirror failure at the start of a run, the menu offers
// a skill, and the steer that calls it reaches the model as text.
test("a live run whose list failed at the start uses the list of the menu from the first read of the menu", async () => {
  let failing = true
  const base = fakeMirrors({ skills: ["marker"] }).mirrors
  const mirrors: Mirrors = {
    ...base,
    skills: (repository, commit) =>
      failing
        ? Promise.reject(new Error("The mirror is busy."))
        : base.skills(repository, commit),
  }
  const lists = createSkillLists({
    db,
    registry: { getAgent: (id) => (id === agent.id ? agent : undefined) },
    mirrors,
  })
  const run = await createRun(db, {
    agentId: agent.id,
    trigger: { kind: "manual" },
    title: "Skills",
    pool: "api",
  })
  await insertWorkspace(db, {
    runId: run.id,
    volume: `agents-ws-${run.id}`,
    branch: "agents/skills",
    baseCommit: "a".repeat(40),
  })

  expect(await lists.open(run.id, agent)).toBeNull()
  expect([...lists.names(run.id)]).toEqual([])

  // The service keeps a failed read for 30s.
  failing = false
  setSystemTime(new Date(Date.now() + 31_000))
  const menu = await lists.ofRun(run.id).finally(() => setSystemTime())
  expect(menu.skills.map((skill) => skill.name)).toEqual(["marker"])
  expect([...lists.names(run.id)]).toEqual(["marker"])
})
