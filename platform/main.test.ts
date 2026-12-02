// The stop for a deploy, on a real service process (spec 5.5). The service
// is platform/main.ts with a fake claude binary (tests/support/stop-service.ts),
// so no model runs. SIGTERM must stop the live run at once, exit with 0
// within the bound, and keep the run in `running`. The next start resumes it.
//
// The start of a fresh install: the project of an installer begins with an
// empty agents folder, and the host probe asks GET /api/agents.

import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Subprocess } from "bun"

import { migrate } from "@/platform/db/migrate"
import { createDb, type Db } from "@/platform/db/pool"
import { getRun, readEventsAfter } from "@/platform/db/runs"
import { serviceOf, startService, stopBoundMs } from "@/platform/main"
import { recoveryPrompt } from "@/platform/runs/recovery"
import type { FakeStep } from "@/tests/support/fake-claude"
import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "@/platform/testing/postgres"
import {
  freePort,
  spawnService,
  until,
  type ServiceProcess,
} from "@/tests/support/service-process"

const root = realpathSync(mkdtempSync(join(tmpdir(), "main-test-")))
const support = join(import.meta.dir, "../tests/support")
const sdkFixtures = join(import.meta.dir, "../tests/fixtures/sdk")

let postgres: TestPostgres
let db: Db
let databaseUrl: string
const children: Subprocess[] = []

beforeAll(async () => {
  postgres = await startPostgres()
  databaseUrl = await postgres.createDatabase()
  await migrate(databaseUrl)
  db = createDb(databaseUrl)
}, POSTGRES_START_TIMEOUT_MS)

afterAll(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL")
      await child.exited
    }
  }
  await db?.close()
  await postgres?.stop()
  rmSync(root, { recursive: true, force: true })
})

type LogEntry = { kind: string; [key: string]: unknown }

// A fake claude that plays the steps, as in the SDK runner tests.
function fakeClaude(name: string, steps: FakeStep[]) {
  const dir = join(root, name)
  mkdirSync(dir)
  const logPath = join(dir, "log.jsonl")
  const scriptPath = join(dir, "script.json")
  const executable = join(dir, "claude")
  writeFileSync(
    scriptPath,
    JSON.stringify({ steps, log: logPath, fixtureDir: sdkFixtures })
  )
  writeFileSync(
    executable,
    `#!/bin/sh\nexec "${process.execPath}" "${join(support, "fake-claude.ts")}" "${scriptPath}" "$@"\n`
  )
  chmodSync(executable, 0o755)
  return {
    executable,
    log(): LogEntry[] {
      if (!existsSync(logPath)) return []
      return readFileSync(logPath, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as LogEntry)
    },
  }
}

async function start(
  port: number,
  executable: string
): Promise<ServiceProcess> {
  const service = await spawnService(join(support, "stop-service.ts"), {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: process.env.TMPDIR,
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl,
    DATA_DIR: join(root, "data"),
    PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
    LISTEN_HOST: "127.0.0.1",
    LISTEN_PORT: String(port),
    CLAUDE_CODE_OAUTH_TOKEN: "plan-token-for-tests",
    FAKE_CLAUDE: executable,
  })
  children.push(service.process)
  return service
}

test("SIGTERM stops a live run at once and exits, and the next start resumes the run", async () => {
  const port = await freePort()
  // The first stream starts and then hangs, as a run in the middle of a
  // model call.
  const first = fakeClaude("first", [
    { type: "wait_user" },
    { type: "fixture", file: "text.jsonl", to: 2 },
    { type: "hang" },
  ])
  const service = await start(port, first.executable)
  const response = await fetch(`${service.url}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: service.url },
    body: JSON.stringify({ agentId: "plain" }),
  })
  expect(response.status).toBe(201)
  const { run } = (await response.json()) as { run: { id: string } }
  await until("run.start", async () => {
    const events = await readEventsAfter(db, run.id, 0)
    return events.some((event) => event.type === "run.start") ? true : null
  })

  const signalled = Date.now()
  service.process.kill("SIGTERM")
  expect(await service.process.exited).toBe(0)
  const stopMs = Date.now() - signalled
  console.log(`the stop took ${stopMs} ms`)
  expect(stopMs).toBeLessThan(stopBoundMs)
  // The child got no interrupt request, and the run stays in `running`.
  expect(first.log().filter((entry) => entry.subtype === "interrupt")).toEqual(
    []
  )
  expect((await getRun(db, run.id))?.state).toBe("running")

  // The second stream ends the turn.
  const second = fakeClaude("second", [
    { type: "wait_user" },
    { type: "fixture", file: "text.jsonl" },
  ])
  const restarted = await start(port, second.executable)
  expect(restarted.recovered).toEqual([run.id])
  const ended = await until("end of the run", async () => {
    const found = await getRun(db, run.id)
    return found?.state === "running" ? null : found
  })
  expect(ended?.state).toBe("succeeded")
  // The new stream resumed the session of the first, with no user action.
  const log = second.log()
  const argv = log.find((entry) => entry.kind === "argv")?.argv as string[]
  expect(argv).toContain(`--resume=${ended?.sessionId}`)
  const prompt = JSON.stringify(log.find((entry) => entry.kind === "user"))
  expect(prompt).toContain(recoveryPrompt)

  restarted.process.kill("SIGINT")
  expect(await restarted.process.exited).toBe(0)
}, 30_000)

test("a stop whose queue fails still stops the runs, the server and the pool", async () => {
  // A real pool on the test database. The other parts record their stop.
  const ownDb = createDb(databaseUrl)
  await ownDb.query("SELECT 1")
  let runsSuspended = false
  let serverStopped = false
  const service = serviceOf({
    db: ownDb,
    executor: {
      suspend: async () => {
        runsSuspended = true
        return ["run-1"]
      },
    } as unknown as Parameters<typeof serviceOf>[0]["executor"],
    triggers: {
      stop: async () => {
        throw new Error("The queue did not stop.")
      },
    } as unknown as Parameters<typeof serviceOf>[0]["triggers"],
    server: {
      url: "http://127.0.0.1:1",
      stop: async () => void (serverStopped = true),
    } as unknown as Parameters<typeof serviceOf>[0]["server"],
    recovered: [],
  })

  await expect(service.stop()).rejects.toThrow("The queue did not stop.")

  expect(runsSuspended).toBe(true)
  expect(serverStopped).toBe(true)
  // The pool is closed: a new query is refused.
  await expect(ownDb.query("SELECT 1")).rejects.toThrow()
})

// Bug: a fresh install with an empty agents folder does not start, so the
// host probe on GET /api/agents fails.
test("a service with an empty agents folder starts and lists no agent", async () => {
  const agentsDir = join(root, "fresh", "agents")
  mkdirSync(agentsDir, { recursive: true })
  const port = await freePort()
  const service = await startService({
    env: {
      DATABASE_URL: await postgres.createDatabase(),
      DATA_DIR: join(root, "fresh", "data"),
      PUBLIC_ORIGIN: `http://127.0.0.1:${port}`,
      LISTEN_HOST: "127.0.0.1",
      LISTEN_PORT: String(port),
    },
    agentsDir,
    log: () => undefined,
  })
  try {
    const response = await fetch(`${service.url}/api/agents`)
    expect(response.status).toBe(200)
    // The folder is outside the working folder of the test, so the response
    // holds no server path, and Home names the default agents/ folder.
    expect(await response.json()).toEqual({ agents: [], folder: null })
  } finally {
    await service.stop()
  }
}, 30_000)

// Bug: a typo in the path of the agents folder starts a service with no
// agents, and nothing says why.
test("a service with no agents folder does not start, and names the folder", async () => {
  const missing = join(root, "missing", "agents")
  await expect(
    startService({
      env: {
        DATABASE_URL: databaseUrl,
        PUBLIC_ORIGIN: "http://127.0.0.1:3000",
      },
      agentsDir: missing,
      log: () => undefined,
    })
  ).rejects.toThrow(`Agent folder "${missing}" does not exist.`)
})
