// The host threads in the list of the hub (hub copy spec 5.14, issue 14),
// end to end: a device reads `GET /v1/threads` and its stream through the
// real server, with a real Postgres. Its own database, so the host rows stay
// out of the copy tests of hub-threads.test.ts.

import {
  HOST_RUNNER,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "@jrnxf/tiller/chat/protocol"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { join } from "node:path"

import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { writePullStates } from "../db/pull-states"
import { createRun } from "../db/runs"
import { snoozeThread } from "../db/threads"
import { insertWorkspace } from "../db/workspaces"
import { createLineServer } from "../hub/line"
import { createExecutor, type Executor } from "../runs/executor"
import { createFakeRunner } from "../runtime/fake-runner"
import { publishThreadChange } from "../threads/changes"
import { startServer, type HttpServer } from "./server"
import { loadConfig } from "@/platform/config"
import { loadRegistry } from "@/platform/registry"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import { signIn, type SignedIn } from "@/tests/support/sign-in"

let postgres: TestPostgres
let db: Db
let executor: Executor
let server: HttpServer
let base: string

beforeAll(async () => {
  postgres = await startPostgres()
  await migrate(postgres.url)
  db = createDb(postgres.url)
  const config = loadConfig({
    DATABASE_URL: postgres.url,
    PUBLIC_ORIGIN: "https://tiller.example.com",
  })
  const registry = await loadRegistry(
    join(import.meta.dir, "../../tests/fixtures/agents"),
  )
  executor = createExecutor({
    db,
    registry,
    runner: createFakeRunner({ recordings: "text" }),
    liveRunLimit: config.liveRunLimit,
  })
  server = startServer({
    config,
    deps: {
      registry,
      db,
      executor,
      line: createLineServer({ db, log: () => {} }),
    },
    port: 0,
  })
  base = `http://127.0.0.1:${server.port}`
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  await server?.stop()
  await executor?.close()
  await db?.close()
  await postgres?.stop()
})

function headersOf(as: SignedIn): Record<string, string> {
  return {
    origin: base,
    authorization: as.authorization,
    [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
  }
}

type Summary = {
  id: string
  runner: string
  snoozedUntil?: number | null
  pullRequests?: { number: number; state: string; repository: string }[]
}

/**
 * The `thread` frames of the list stream, until `done` holds for the
 * summaries of the frames so far. Five seconds at most.
 */
async function streamUntil(
  as: SignedIn,
  done: (summaries: readonly Summary[]) => boolean,
  onOpen: () => void = () => undefined,
): Promise<Summary[]> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), 5000)
  const response = await fetch(new URL("/v1/threads/events", base), {
    headers: headersOf(as),
    signal: abort.signal,
  })
  expect(response.status).toBe(200)
  const reader = response.body?.getReader()
  if (reader === undefined) throw new Error("The stream has no body.")
  const decoder = new TextDecoder()
  const summaries: Summary[] = []
  let text = ""
  let opened = false
  try {
    for (;;) {
      const { done: end, value } = await reader.read()
      if (end) break
      text += decoder.decode(value, { stream: true })
      let cut = text.indexOf("\n\n")
      while (cut >= 0) {
        const message = text.slice(0, cut)
        text = text.slice(cut + 2)
        cut = text.indexOf("\n\n")
        const data = message
          .split("\n")
          .find((line) => line.startsWith("data: "))
        if (message.includes("event: thread\n") && data !== undefined) {
          const frame = JSON.parse(data.slice(6)) as { summary: Summary }
          summaries.push(frame.summary)
        }
        if (message.includes("event: live") && !opened) {
          opened = true
          onOpen()
        }
      }
      if (done(summaries)) return summaries
    }
  } finally {
    clearTimeout(timer)
    abort.abort()
  }
  return summaries
}

// Bug of the issue: "a host thread drops its pull requests on the move to
// the hub list". The client map read `pullRequest` and the snooze from the
// host API, so the summary of the hub must carry both, in the first read and
// in the stream, whose replay replaces the list at `live`.
test("host summaries keep their pullRequests and snoozedUntil on the hub list", async () => {
  const { id: chain } = await createRun(db, {
    agentId: "pr-agent",
    trigger: { kind: "manual" },
    title: "Fix the login form",
    pool: "plan",
  })
  await db.pool.query(
    `UPDATE runs SET state = 'succeeded', started_at = created_at,
       ended_at = created_at + interval '5 minutes'
     WHERE id = $1`,
    [chain],
  )
  await insertWorkspace(db, {
    runId: chain,
    volume: `v-${chain}`,
    branch: "agent/pr-agent/1",
    repository: "acme/web",
    github: { pullRequest: 7, branchHead: null, pushedCommit: null },
  })
  await writePullStates(
    db,
    [
      {
        repository: "acme/web",
        number: 7,
        state: "merged",
        mergedAt: new Date(),
        closedAt: new Date(),
      },
    ],
    new Date(),
  )
  const until = new Date(Date.now() + 60 * 60_000)
  expect(await snoozeThread(db, chain, until)).toBe(true)
  const device = await signIn(db)
  const host = (summary: Summary | undefined) => ({
    runner: summary?.runner,
    snoozedUntil: summary?.snoozedUntil,
    pullRequests: summary?.pullRequests?.map((pr) => ({
      number: pr.number,
      state: pr.state,
      repository: pr.repository,
    })),
  })
  const expected = {
    runner: HOST_RUNNER,
    snoozedUntil: until.getTime(),
    pullRequests: [{ number: 7, state: "merged", repository: "acme/web" }],
  }

  const response = await fetch(new URL("/v1/threads", base), {
    headers: headersOf(device),
  })
  expect(response.status).toBe(200)
  const { threads } = (await response.json()) as { threads: Summary[] }
  // Once each: the host sidebar and its settled page can both name it.
  expect(threads.filter((summary) => summary.id === chain)).toHaveLength(1)
  expect(host(threads.find((summary) => summary.id === chain))).toEqual(
    expected,
  )

  // The replay of the stream, and a wake that the stream pushes live.
  const woken = await streamUntil(
    device,
    (summaries) =>
      summaries.some(
        (summary) => summary.id === chain && summary.snoozedUntil === null,
      ),
    () => {
      void db.pool
        .query(`UPDATE threads SET snoozed_until = NULL WHERE chain = $1`, [
          chain,
        ])
        .then(() => publishThreadChange(chain))
    },
  )
  expect(host(woken.find((summary) => summary.id === chain))).toEqual(expected)
  expect(host(woken.findLast((summary) => summary.id === chain))).toEqual({
    ...expected,
    snoozedUntil: null,
  })
})
