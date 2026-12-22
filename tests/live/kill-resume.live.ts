// A hard kill during a write call, then a new start (spec 5.5, 5.6, risk
// R4). The service runs as its own process (tests/live/kill-resume-service.ts,
// which is platform/main.ts with the agents of tests/live/agents). A real
// Haiku run reads a note, then saves one. The save handler saves its note
// and hangs, and the test sends SIGKILL to the service. A new service on the
// same database and data dir then resumes the run from the session store,
// with no user action. The reconcile of the save finds the note, so the
// handler does not run again, and the read does not run again either.
//
// It guards the alpha `sessionStoreFlush: 'eager'` (R4): an SDK upgrade that
// breaks the store breaks this test. One run costs about 0.001 USD.

import { toSdkName } from "@jrnxf/agents/chat/protocol"
import { afterAll, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { removeClaudeProject } from "./support"
import { listToolCalls } from "@/platform/db/ledger"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, readEventsAfter, type RunRecord } from "@/platform/db/runs"
import { startPostgres, type TestPostgres } from "@/platform/testing/postgres"
import { freePort, spawnService, until } from "@/tests/support/service-process"
import { fetchAs, signIn } from "@/tests/support/sign-in"

import type { Subprocess } from "bun"

import type { HandlerCall } from "./agents/kill-resume"

const agentId = "live-kill-resume"
const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "live-kill-resume-")))
// The files of the tools, next to the work dirs and not in them.
const toolDir = join(dataDir, "tool-files")
mkdirSync(toolDir)

let postgres: TestPostgres | undefined
let db: Db | undefined
const services: Subprocess[] = []

afterAll(async () => {
  for (const service of services) {
    if (service.exitCode === null && service.signalCode === null) {
      service.kill("SIGKILL")
      await service.exited
    }
  }
  await db?.close()
  await postgres?.stop()
  rmSync(dataDir, { recursive: true, force: true })
  removeClaudeProject(dataDir, agentId)
})

function startService(databaseUrl: string, port: number, hang: boolean) {
  return spawnService(join(import.meta.dir, "kill-resume-service.ts"), {
    ...process.env,
    DATABASE_URL: databaseUrl,
    DATA_DIR: dataDir,
    PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    LISTEN_HOST: "127.0.0.1",
    LISTEN_PORT: String(port),
    KILL_RESUME_DIR: toolDir,
    KILL_RESUME_HANG: hang ? "1" : "0",
  }).then((service) => {
    services.push(service.process)
    return service
  })
}

// Every process under `pid`, deepest first.
async function descendants(pid: number): Promise<number[]> {
  const out = await Bun.$`pgrep -P ${pid}`.nothrow().quiet().text()
  const children = out
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(Number)
  const below = await Promise.all(children.map(descendants))
  return [...below.flat(), ...children]
}

function handlerCalls(): HandlerCall[] {
  const path = join(toolDir, "calls.jsonl")
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as HandlerCall)
}

test("a hard kill during a write call, then a start: the run resumes, and no tool runs again", async () => {
  postgres = await startPostgres()
  const databaseUrl = await postgres.createDatabase()
  const port = await freePort()

  const first = await startService(databaseUrl, port, true)
  db = createDb(databaseUrl)
  const api = fetchAs(await signIn(db))
  const response = await api(`${first.url}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: first.url },
    body: JSON.stringify({ agentId }),
  })
  expect(response.status).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }

  // The save handler saved its note and hangs.
  const saveId = await until("call of notes.save", () =>
    existsSync(join(toolDir, "entered"))
      ? readFileSync(join(toolDir, "entered"), "utf8")
      : null,
  )

  // The hard kill. The claude child of the run dies too, as a service
  // manager kills the whole process group of a service.
  const children = await descendants(first.process.pid)
  first.process.kill("SIGKILL")
  await first.process.exited
  for (const pid of children) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // It ended with its parent.
    }
  }
  const killed = await getRun(db, run.id)
  expect(killed?.state).toBe("running")
  const before = await listToolCalls(db, run.id)
  expect(
    before.map((call) => [call.toolName, call.toolUseId, call.state]),
  ).toContainEqual(["notes.save", saveId, "started"])
  console.log(
    `killed the service during the call ${saveId}, children ${children.join(",")}`,
  )

  const second = await startService(databaseUrl, port, false)
  expect(second.recovered).toEqual([run.id])
  const ended = await until(
    "end of the run",
    async (): Promise<RunRecord | null> => {
      const found = await getRun(db as Db, run.id)
      return found !== null &&
        ["succeeded", "failed", "cancelled", "waiting"].includes(found.state)
        ? found
        : null
    },
  )
  console.log(
    `run ${ended.state}: session ${ended.sessionId}, cost ${ended.costUsd} USD, failure ${ended.failureMessage ?? "none"}`,
  )
  expect(ended.state).toBe("succeeded")

  // Each handler ran one time, in the first process.
  const calls = handlerCalls()
  console.log(`handler calls: ${JSON.stringify(calls)}`)
  expect(calls.filter((call) => call.tool === "notes.read")).toHaveLength(1)
  expect(calls.filter((call) => call.tool === "notes.save")).toHaveLength(1)
  expect(new Set(calls.map((call) => call.pid)).size).toBe(1)

  // The reconcile gave the result of the save.
  const ledger = await listToolCalls(db, run.id)
  const save = ledger.find((call) => call.toolUseId === saveId)
  expect(save).toMatchObject({ state: "done", source: "reconcile" })

  // The finished read step did not start again. The log has one entry for
  // each seq.
  const events = await readEventsAfter(db, run.id, 0)
  const toolStarts = events.flatMap((event) =>
    event.type === "step.start" && event.kind === "tool"
      ? [event.toolName]
      : [],
  )
  expect(
    toolStarts.filter((name) => name === toSdkName("notes.read")),
  ).toHaveLength(1)
  expect(
    toolStarts.filter((name) => name === toSdkName("notes.save")),
  ).toHaveLength(1)
  expect(events.map((event) => event.seq)).toEqual(
    events.map((_, index) => index + 1),
  )
  expect(events.filter((event) => event.type === "run.start")).toHaveLength(2)

  // The stop of the second service.
  second.process.kill("SIGTERM")
  expect(await second.process.exited).toBe(0)
}, 240_000)
