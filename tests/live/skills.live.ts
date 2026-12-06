// The skills of a repository on the real `claude` (interactive session spec
// 5.4). A sandbox run of the real executor, Podman and model proxy, with the
// proxy upstream on a fake Messages API (fake-model-api.ts), so the check
// costs nothing and needs no token. It needs Podman and the image
// agents-sandbox:2.
//
// The repository has one skill. The run starts with `/<skill> <args>`. The
// check shows that:
// - the built-in commands and the bundled skills in the init frame of the
//   pinned `claude` are the names of `builtinCommands`, so an update of
//   `claude` that adds a name fails here before a release
// - `claude` runs the skill: the model gets the text of its SKILL.md
//
// The spec also asks for an image after the text of the skill call. That
// part waits for the image blocks of the attachments task.
//
// Run: bun run test:live skills

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk"

import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, type RunRecord } from "@/platform/db/runs"
import { defineAgent, manual } from "@/platform/define"
import { builtinCommands } from "@/platform/runs/slash"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { until } from "@/tests/support/service-process"
import { testInstance } from "@/tests/support/sandbox"
import { startFakeModelApi, type FakeModelApi } from "./fake-model-api"
import {
  makeBareRepository,
  MODEL,
  REPOSITORY,
  startHarness,
  type Harness,
} from "./sandbox-harness"

const skill = "live-marker"
const marker = "SKILLBODY-7781"

const agent = defineAgent({
  id: "live-skills",
  description: "Sends the message of the owner as it is.",
  model: MODEL,
  pool: "plan",
  budget: { usdPerWeek: 5, atBudget: "ask" },
  triggers: [manual({ input: { label: "Message", required: true } })],
  tools: [],
  workspace: { repository: REPOSITORY },
  title: () => "Skills",
  limits: { maxTurns: 4, maxMinutes: 5, maxUsd: 0.5 },
  prompt: ({ input }) => String(input ?? ""),
})

type InitFrame = Extract<SDKMessage, { type: "system"; subtype: "init" }>

let api: FakeModelApi
let postgres: TestPostgres
let db: Db
let dataDir: string
let harness: Harness
const inits: InitFrame[] = []

// The real query, with a tap on the init frames.
const tapped: typeof query = (params) => {
  const run = query(params)
  const iterate = run[Symbol.asyncIterator].bind(run)
  run[Symbol.asyncIterator] = async function* () {
    for await (const message of { [Symbol.asyncIterator]: iterate }) {
      if (message.type === "system" && message.subtype === "init") {
        inits.push(message)
      }
      yield message
    }
  }
  return run
}

beforeAll(async () => {
  api = startFakeModelApi()
  postgres = await startPostgres()
  const url = await postgres.createDatabase()
  await migrate(url)
  db = createDb(url)
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-skills-")))
  const bare = makeBareRepository(dataDir, {
    "README.md": "# Live\n",
    [`.claude/skills/${skill}/SKILL.md`]: [
      "---",
      `name: ${skill}`,
      "description: Says the marker word.",
      "---",
      "",
      `Answer with the word ${marker} and nothing else.`,
      "",
    ].join("\n"),
  })
  harness = startHarness({
    db,
    agents: [agent],
    dataDir,
    bare,
    instance: testInstance(),
    modelUpstream: api.url,
    query: tapped,
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await harness?.executor.close()
  // The sandboxes of this instance only: no real run is in it.
  for (const entry of (await harness?.sandbox.list()) ?? []) {
    await harness.sandbox.remove(entry.runId)
  }
  await harness?.github.stop()
  await api?.stop()
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
})

const settled = (runId: string): Promise<RunRecord> =>
  until(
    `the run ${runId} ends`,
    async () => {
      const run = await getRun(db, runId)
      return run !== null &&
        ["succeeded", "failed", "cancelled"].includes(run.state)
        ? run
        : null
    },
    180_000
  )

test("the pinned claude has the built-in names of the slash rule, and runs a skill of the repository", async () => {
  const input = `/${skill} please`
  const submitted = await harness.executor.submit({
    agentId: agent.id,
    trigger: { kind: "manual" },
    input,
  })
  const run = await settled(submitted.id)
  expect(run.state).toBe("succeeded")
  // The rule stored no escaped text. The marker below shows the skill call.
  expect(run.input).toBe(input)

  const init = inits[0]
  expect(init).toBeDefined()
  const names = new Set([...init!.slash_commands, ...init!.skills])
  // The skill of the repository is in the frame too. MCP prompts would have
  // a `mcp__` name, and no agent here has one.
  names.delete(skill)
  console.log("init names", JSON.stringify([...names].sort()))
  expect([...names].sort()).toEqual([...builtinCommands].sort())

  // `claude` expanded the skill before the model call. A side request of
  // `claude`, such as a title call, can come first.
  const call = api
    .messages()
    .find((request) => JSON.stringify(request.body.messages).includes(marker))
  expect(call).toBeDefined()
}, 300_000)
