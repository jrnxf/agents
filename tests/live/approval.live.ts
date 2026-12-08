// Approvals on the real SDK (spec 5.7). Each test runs a real Haiku run
// through the executor, a test Postgres and the SDK runner. The agent asks
// for one `ask` tool call, the run waits, the owner answers, and the run
// resumes from the database. The two tests cost about 0.0005 USD together.
//
// What the live runs showed (2026-11-28): the run waits with no process.
// On the resume the CLI runs the PreToolUse hook again for the deferred
// call, with the same tool use id, and the stored answer decides it. An
// approved call runs one time. The approve note reaches the model in the
// first message of the resume, and the deny note in the tool result.

import {
  query,
  type Options,
  type SessionStore,
  type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { removeClaudeProject } from "./support"
import { createApprovals } from "@/platform/controls/approvals"
import { listApprovals } from "@/platform/db/approvals"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, readEventsAfter, type RunRecord } from "@/platform/db/runs"
import {
  defineAgent,
  defineTool,
  manual,
  type Agent,
  type AgentDefinition,
} from "@/platform/define"
import { createExecutor, type Executor } from "@/platform/runs/executor"
import { configDirVariable, type Credentials } from "@/platform/runtime/env"
import { createSdkRunner } from "@/platform/runtime/sdk-runner"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { StoredEvent } from "@jrnxf/agents/chat/protocol"

import type { Registry } from "@/platform/registry"

const planVariable = "CLAUDE_CODE_OAUTH_TOKEN"
const apiVariable = "ANTHROPIC_API_KEY"

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-approval-")))

/** Every handler call, so a test can prove that the tool ran one time. */
const saved: { title: string; toolUseId: string }[] = []

const saveNote = defineTool({
  name: "notes.save",
  description: "Saves a note with a title.",
  effect: "write",
  input: z.object({ title: z.string() }),
  approval: (input) => ({
    question: `Save the note "${input.title}"?`,
    effect: "Writes a note.",
    fields: [{ label: "Title", value: input.title }],
  }),
  handler: async (input, context) => {
    saved.push({ title: input.title, toolUseId: context.toolCall.id })
    return `Saved the note ${input.title}.`
  },
})

const shared = {
  id: "live-approval",
  description: "The live approval test",
  model: "claude-haiku-5-5",
  triggers: [manual()],
  tools: [saveNote],
  limits: { maxTurns: 4 },
  title: () => "Live approval",
  prompt: () =>
    'Call the notes save tool one time with the title "trip". Do not call it again, also when it is denied. Then reply with one short sentence. When the owner adds a note, the sentence names the place in the note.',
}

type Setup = {
  definition: AgentDefinition
  credentials: Credentials
  storedLogin: boolean
}

function setupLogin(): Setup {
  const planToken = process.env[planVariable]
  if (planToken !== undefined && planToken !== "") {
    return {
      definition: {
        ...shared,
        pool: "plan",
        budget: { usdPerWeek: 5, atBudget: "ask" },
      },
      credentials: { planToken },
      storedLogin: false,
    }
  }
  const apiKey = process.env[apiVariable]
  if (apiKey !== undefined && apiKey !== "") {
    return {
      definition: {
        ...shared,
        pool: "api",
        budget: { usdPerMonth: 5, atBudget: "ask" },
      },
      credentials: { apiKey },
      storedLogin: false,
    }
  }
  return {
    definition: {
      ...shared,
      pool: "plan",
      budget: { usdPerWeek: 5, atBudget: "ask" },
    },
    credentials: { planToken: "placeholder-for-the-stored-login" },
    storedLogin: true,
  }
}

function keyOf(key: { projectKey: string; sessionId: string }): string {
  return `${key.projectKey}/${key.sessionId}`
}

function memoryStore(): SessionStore {
  const entries = new Map<string, SessionStoreEntry[]>()
  return {
    append: async (key, added) => {
      entries.set(keyOf(key), [...(entries.get(keyOf(key)) ?? []), ...added])
    },
    load: async (key) => entries.get(keyOf(key)) ?? null,
  }
}

function withoutCredential(options: Options | undefined): Options | undefined {
  if (options?.env === undefined) return options
  const env = { ...options.env }
  delete env[planVariable]
  delete env[apiVariable]
  delete env[configDirVariable]
  return { ...options, env }
}

let postgres: TestPostgres
let db: Db
let executor: Executor
let agent: Agent

beforeAll(async () => {
  postgres = await startPostgres()
  const url = await postgres.createDatabase()
  await migrate(url)
  db = createDb(url)
  const { definition, credentials, storedLogin } = setupLogin()
  agent = defineAgent(definition)
  const registry: Registry = {
    list: () => [agent],
    agents: () => [agent],
    get: (id) => (id === agent.id ? agent : undefined),
    getAgent: (id) => (id === agent.id ? agent : undefined),
    source: () => undefined,
  }
  const live: typeof query = (params) =>
    query({
      ...params,
      options: storedLogin ? withoutCredential(params.options) : params.options,
    })
  executor = createExecutor({
    db,
    registry,
    liveRunLimit: 2,
    runner: createSdkRunner({
      sessionStore: memoryStore(),
      dataDir,
      credentials,
      sourceEnv: process.env,
      query: live,
    }),
  })
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await executor?.close()
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
  removeClaudeProject(dataDir, "live-approval")
})

async function settled(runId: string, states: string[]): Promise<RunRecord> {
  const start = Date.now()
  for (;;) {
    const run = await getRun(db, runId)
    if (run !== null && states.includes(run.state)) return run
    if (Date.now() - start > 90_000) {
      throw new Error(`The run ${runId} is ${run?.state}, not ${states}.`)
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function report(name: string, run: RunRecord) {
  // The session id names the session file that the CLI writes under the
  // config dir, for the cleanup after a live run.
  console.log(`${name}: session ${run.sessionId}, cost ${run.costUsd} USD`)
}

function lastResultText(events: StoredEvent[]): string {
  const result = events.findLast((event) => event.type === "result")
  return result?.type === "result" ? (result.text ?? "") : ""
}

// A place name that the model cannot guess, so the reply shows the note.
const word = () => `Camp${Math.floor(Math.random() * 9000 + 1000)}`

// Starts a run and waits for its approval. Then answers it.
async function askAndAnswer(
  decision: "approve" | "deny",
  note: string,
): Promise<{ run: RunRecord; events: StoredEvent[] }> {
  saved.length = 0
  const approvals = createApprovals({ db, executor })
  const submitted = await executor.submit({
    agentId: agent.id,
    trigger: { kind: "manual" },
  })
  const waiting = await settled(submitted.id, ["waiting", "failed"])
  expect(waiting.state).toBe("waiting")
  // The tool does not run before the answer.
  expect(saved).toEqual([])
  const [approval, ...more] = await listApprovals(db, submitted.id)
  expect(more).toEqual([])
  expect(approval).toMatchObject({
    toolName: "notes.save",
    state: "pending",
    question: 'Save the note "trip"?',
  })
  await approvals.answer(approval?.id ?? "", { decision, note })
  // The answer queues the resume, so the executor is idle after its end.
  await executor.idle()
  const run = await getRun(db, submitted.id)
  if (run === null) throw new Error("No run.")
  return { run, events: await readEventsAfter(db, run.id, 0) }
}

test("an approved call runs one time, and the model sees the note", async () => {
  const code = word()
  const { run, events } = await askAndAnswer(
    "approve",
    `The tent is at ${code}.`,
  )
  report("approve", run)
  expect(run.state).toBe("succeeded")
  expect(saved.length).toBe(1)
  expect(saved[0]?.title).toBe("trip")
  const [approval] = await listApprovals(db, run.id)
  expect(approval).toMatchObject({ state: "approved", uses: 1 })
  // The tool ran for the call that the owner approved.
  expect(saved[0]?.toolUseId).toBe(approval?.toolUseId ?? "")
  expect(lastResultText(events)).toContain(code)
}, 120_000)

test("a denied call does not run, and the model sees the note", async () => {
  const code = word()
  const { run, events } = await askAndAnswer(
    "deny",
    `Not now. The trip moved to ${code}.`,
  )
  report("deny", run)
  expect(run.state).toBe("succeeded")
  expect(saved).toEqual([])
  const denied = events.find(
    (event) => event.type === "tool.result" && event.isError,
  )
  expect(denied?.type === "tool.result" ? denied.output : "").toContain(code)
  expect(lastResultText(events)).toContain(code)
}, 120_000)
