// Retry on the real SDK (spec 5.8, risk U3). It runs real Haiku queries
// through the SDK runner and the Postgres session store of the service.
// The agent looks up two code words. The second lookup fails, so the run
// fails at that step. Then a resume with `forkSession: true` goes on from
// the failed session.
//
// What the live runs showed (three runs, Haiku, SDK 0.3.332, 2026-11-28):
// - The fork has a new session id each time. The stored entries of the
//   failed session are byte for byte the same before and after the fork.
// - The fork stream starts with no replay of the old steps. The mapper goes
//   on at the saved nextStep and nextSeq.
// - The model has the earlier context: the reply names the first word, and
//   the fork does not look up "first" again. It redoes the failed lookup.
// - A fork of a session with no result starts its totals at 0. A fork of a
//   session with a result goes on from the totals of that result. So a
//   retry subtracts the totals of the failed run (`usageAfter`).
// - The cost of a fork was 0.00011 to 0.00020 USD. A failed run has
//   no result, so it reports no cost.
// - Only the sessions that are not forks wrote local session files.
// - A defect from before T27, now fixed: the SDK ended the CLI only about
//   2 s after a tool failure, and the model went on in that time. The
//   failed run held steps 3 to 6, and the fork saw them. The runner now
//   seals the mapper and interrupts the turn at the failure, with no abort
//   (the abort is the fallback after the grace). The run stays failed with
//   the tool failure as its reason. A live run had steps 1 and 2 on the
//   failed run, and its session ends with the interrupt entry of the CLI.
//   The model never sees the error text of the tool (A12): the result of
//   the failed call is the interrupt text of the CLI.

import { query, type Options } from "@anthropic-ai/claude-agent-sdk"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

import { removeClaudeProject } from "./support"
import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import {
  defineAgent,
  defineTool,
  manual,
  type AgentDefinition,
} from "@/platform/define"
import { retryPrompt } from "@/platform/runs/executor"
import { configDirVariable, type Credentials } from "@/platform/runtime/env"
import { createSdkRunner } from "@/platform/runtime/sdk-runner"
import { PostgresSessionStore } from "@/platform/runtime/session-store"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"

import type { PlatformEvent } from "@jrnxf/agents/chat/protocol"

import type { RunOutcome } from "@/platform/runtime/runner"

const planVariable = "CLAUDE_CODE_OAUTH_TOKEN"
const apiVariable = "ANTHROPIC_API_KEY"

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-retry-")))

const words = {
  first: `WORD${Math.floor(Math.random() * 9000 + 1000)}`,
  second: `WORD${Math.floor(Math.random() * 9000 + 1000)}`,
}
// The second lookup fails while this is true.
let failSecond = true
const lookups: string[] = []

const lookup = defineTool({
  name: "codes.lookup",
  description: "Looks up the code word of a key.",
  effect: "read",
  input: z.object({ key: z.enum(["first", "second"]) }),
  handler: async (input) => {
    lookups.push(input.key)
    if (input.key === "second" && failSecond) {
      throw new Error("The code service is down.")
    }
    return `The code word of ${input.key} is ${words[input.key]}.`
  },
})

const shared = {
  id: "live-retry",
  description: "The live retry test",
  model: "claude-haiku-5-5",
  triggers: [manual()],
  tools: [lookup],
  limits: { maxTurns: 6 },
  title: () => "Live retry",
  prompt: () =>
    'Call the codes lookup tool with the key "first". After it returns, call it with the key "second". Call the tool one key at a time. Then reply with one short sentence that names both code words.',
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

beforeAll(async () => {
  postgres = await startPostgres()
  const url = await postgres.createDatabase()
  await migrate(url)
  db = createDb(url)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
  removeClaudeProject(dataDir, "live-retry")
})

type Row = { project_key: string; subpath: string | null; entry: string }

// The stored entries of one session as text, so a compare is byte for byte.
async function entriesOf(sessionId: string): Promise<Row[]> {
  return db.query<Row>(
    `SELECT project_key, subpath, entry::text AS entry FROM session_entries
     WHERE session_id = $1 ORDER BY id`,
    [sessionId],
  )
}

function report(name: string, outcome: RunOutcome) {
  // The session id names the session file that the CLI writes under the
  // config dir, for the cleanup after a live run.
  console.log(
    `${name}: session ${outcome.sessionId}, status ${outcome.status}, cost ${outcome.result?.totalCostUsd} USD`,
  )
}

function summary(events: PlatformEvent[]): string[] {
  return events.flatMap((event) => {
    if (event.type === "step.start")
      return [`start ${event.step} ${event.kind}`]
    if (event.type === "step.end") return [`end ${event.step} ${event.status}`]
    if (event.type === "tool.input") {
      return [`input ${event.step} ${JSON.stringify(event.input)}`]
    }
    if (event.type === "tool.result") {
      return [`result ${event.step} ${event.isError} ${event.output}`]
    }
    if (event.type === "cost") {
      return [`cost ${event.queryCostUsd} total ${event.totalCostUsd}`]
    }
    return []
  })
}

test("a fork of a failed session has the context and goes on", async () => {
  const { definition, credentials, storedLogin } = setupLogin()
  const agent = defineAgent(definition)
  const live: typeof query = (params) =>
    query({
      ...params,
      options: storedLogin ? withoutCredential(params.options) : params.options,
    })
  const runner = createSdkRunner({
    sessionStore: new PostgresSessionStore(db),
    dataDir,
    credentials,
    sourceEnv: process.env,
    query: live,
  })
  const context = { now: new Date(), input: null, runNumber: 1 }

  const first = runner.start({ agent, run: { id: "live-retry-1" }, context })
  const firstEvents: PlatformEvent[] = []
  for await (const event of first.events) firstEvents.push(event)
  const failed = await first.outcome
  report("failed", failed)
  console.log(summary(firstEvents).join("\n"))
  console.log("mapper state", JSON.stringify(failed.mapperState))
  if (failed.status !== "failed") throw new Error(`status ${failed.status}`)
  expect(failed.failure.kind).toBe("tool")
  // No step after the failed one: the run stops the turn at the failure.
  const failedStep = firstEvents.find(
    (event) => event.type === "tool.result" && event.isError,
  )
  if (failedStep?.type !== "tool.result" || failedStep.step === null) {
    throw new Error("no failed tool step")
  }
  const stepNumbers = firstEvents.flatMap((event) =>
    event.type === "step.start" ? [event.step] : [],
  )
  console.log(`steps ${stepNumbers.join(",")}, failed step ${failedStep.step}`)
  expect(Math.max(...stepNumbers)).toBe(failedStep.step)
  expect(failed.mapperState.nextStep).toBe(failedStep.step + 1)
  const failedSession = failed.sessionId ?? ""
  expect(failedSession).not.toBe("")

  const before = await entriesOf(failedSession)
  console.log(`failed session entries: ${before.length}`)
  for (const row of before.slice(-4)) {
    console.log(`tail: ${row.entry.slice(0, 400)}`)
  }

  failSecond = false
  const second = runner.resume({
    agent,
    run: { id: "live-retry-2" },
    context,
    sessionId: failedSession,
    mapperState: { ...failed.mapperState, waitingTools: [] },
    forkSession: true,
    prompt: retryPrompt,
  })
  const secondEvents: PlatformEvent[] = []
  for await (const event of second.events) secondEvents.push(event)
  const forked = await second.outcome
  report("fork", forked)
  console.log(summary(secondEvents).join("\n"))
  console.log("lookups", JSON.stringify(lookups))

  const after = await entriesOf(failedSession)
  const forkEntries = await entriesOf(forked.sessionId ?? "")
  console.log(`fork session entries: ${forkEntries.length}`)

  expect(forked.status).toBe("finished")
  expect(forked.sessionId).not.toBeNull()
  expect(forked.sessionId).not.toBe(failedSession)
  expect(after).toEqual(before)
  expect(forkEntries.length).toBeGreaterThan(0)
  // The first word came only in the failed run, so the model has that
  // context. The second word came only in the fork.
  const text = forked.result?.text ?? ""
  expect(text).toContain(words.first)
  expect(text).toContain(words.second)
  expect(lookups.filter((key) => key === "first")).toHaveLength(1)

  // A fork of a session that saved a result: the SDK says the totals then
  // go on from that result. The retry subtracts them, so this shows it.
  const third = runner.resume({
    agent,
    run: { id: "live-retry-3" },
    context,
    sessionId: forked.sessionId ?? "",
    mapperState: forked.mapperState,
    forkSession: true,
    prompt: "Reply with the word OK and nothing else.",
  })
  for await (const event of third.events) void event
  const again = await third.outcome
  report("fork of a finished session", again)
  console.log(
    "usage of the fork",
    JSON.stringify(forked.result?.usage),
    "usage of its fork",
    JSON.stringify(again.result?.usage),
  )
  expect(again.status).toBe("finished")
  expect(again.sessionId).not.toBe(forked.sessionId)
}, 180_000)
