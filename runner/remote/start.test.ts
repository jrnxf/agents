// `start --json` and `stop --json` (runner spec 5.19). The risks: a runner
// that ends with the SSH session that started it, a second runner on one
// store, a stop that ends a runner of a service, and a stop that signals a
// process that a stale or planted run file names.
import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { stoppedResult } from "../drivers/fake"
import { SOCKET_FILE } from "../launchd/paths"
import {
  processStart,
  readRunFile,
  RUN_FILE,
  stopRunner,
  writeRunFile,
} from "./start"

const MAIN = join(import.meta.dir, "..", "main.ts")

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
})

function kill(pid: number) {
  try {
    process.kill(pid, "SIGKILL")
  } catch {
    // Gone already.
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A data folder short enough for the socket path, and the env of a runner. */
function runnerEnv() {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  const script = join(folder, "script.json")
  const result = { ...stoppedResult, status: "success", subtype: "success" }
  writeFileSync(
    script,
    JSON.stringify({
      start: { steps: [], result },
      resume: { steps: [], result },
    }),
  )
  const data = join(folder, "data")
  cleanups.push(() => {
    const run = readRunFile(data)
    if (run !== null) kill(run.pid)
    rmSync(folder, { recursive: true, force: true })
  })
  const env = {
    ...process.env,
    SHELL: "",
    AGENTS_RUNNER_DATA: data,
    AGENTS_RUNNER_LOGS: join(folder, "logs"),
    AGENTS_RUNNER_FAKE_SCRIPT: script,
  }
  return { data, env }
}

async function cli(
  action: "start" | "stop",
  env: Record<string, string | undefined>,
) {
  const child = Bun.spawn(["bun", MAIN, action, "--json"], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const out = await new Response(child.stdout).text()
  return { status: await child.exited, line: JSON.parse(out) }
}

async function answers(socket: string): Promise<string | null> {
  try {
    const response = await fetch("http://runner/v1/info", {
      unix: socket,
      keepalive: false,
    })
    return ((await response.json()) as { id: string }).id
  } catch {
    return null
  }
}

test("a started runner outlives the hangup of its session, a second start reuses it, and stop ends it", async () => {
  const { data, env } = runnerEnv()
  // The SSH session: a process group that `start` runs in, and that stays
  // until the hangup, as the shell of a session does.
  const session = Bun.spawn(
    ["sh", "-c", `"$0" "$1" start --json; exec sleep 60`, "bun", MAIN],
    { env, stdout: "pipe", stderr: "ignore", detached: true },
  )
  cleanups.push(() => kill(session.pid))
  const reader = session.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let out = ""
  while (!out.includes("\n")) {
    const chunk = await reader.read()
    if (chunk.done) break
    out += chunk.value
  }
  const first = JSON.parse(out)
  expect(first).toMatchObject({
    ok: true,
    status: "up",
    managed: "plain",
    started: true,
    build: "source",
  })
  const run = readRunFile(data)
  expect(run?.socket).toBe(first.socket)

  // The end of the session: SIGHUP to its whole group.
  process.kill(-session.pid, "SIGHUP")
  await session.exited
  expect(await answers(first.socket)).toBe(first.id)

  const second = await cli("start", env)
  expect(second.status).toBe(0)
  expect(second.line).toMatchObject({
    status: "up",
    managed: "plain",
    started: false,
    id: first.id,
  })

  const stop = await cli("stop", env)
  expect(stop).toEqual({
    status: 0,
    line: { ok: true, action: "stop", status: "down", stopped: true },
  })
  expect(existsSync(join(data, RUN_FILE))).toBe(false)
  expect(await answers(first.socket)).toBeNull()
  expect(run === null ? false : alive(run.pid)).toBe(false)
}, 60_000)

test("stop refuses a runner that start did not start, and start reports it", async () => {
  const { data, env } = runnerEnv()
  // A runner that runs by hand, as a service or a terminal runs it.
  const runner = Bun.spawn(["bun", MAIN], {
    env,
    stdout: "pipe",
    stderr: "ignore",
  })
  cleanups.push(() => kill(runner.pid))
  const reader = runner.stdout.pipeThrough(new TextDecoderStream()).getReader()
  let out = ""
  while (!out.includes("The runner serves")) {
    const chunk = await reader.read()
    if (chunk.done) throw new Error("The runner exited.")
    out += chunk.value
  }
  void reader.cancel()
  expect(readRunFile(data)).toBeNull()

  const start = await cli("start", env)
  expect(start.line).toMatchObject({
    ok: true,
    status: "up",
    managed: "other",
    started: false,
  })
  const stop = await cli("stop", env)
  expect(stop.status).toBe(1)
  expect(stop.line).toMatchObject({ ok: false, managed: "other" })
  expect(await answers(join(data, SOCKET_FILE))).toBe(start.line.id)
}, 60_000)

test("a stale or planted run file gets no signal", async () => {
  const folder = mkdtempSync(join(tmpdir(), "rs-"))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  // A process of the owner, which a run file names.
  const other = Bun.spawn(["sleep", "60"], {
    stdout: "ignore",
    stderr: "ignore",
  })
  cleanups.push(() => kill(other.pid))
  const startedAt = await processStart(other.pid)
  if (startedAt === null) throw new Error("No start time.")
  const options = { folder, command: [], execPath: process.execPath }
  const planted = {
    pid: other.pid,
    build: "source",
    binary: process.execPath,
    socket: join(folder, SOCKET_FILE),
  }

  // The pid and its start time match, but it runs another binary.
  writeRunFile(folder, { ...planted, startedAt })
  expect(await stopRunner(options)).toMatchObject({ ok: true, stopped: false })
  // The system gave the pid of a runner that ended to another process.
  writeRunFile(folder, { ...planted, startedAt: startedAt - 60_000 })
  expect(await stopRunner(options)).toMatchObject({ ok: true, stopped: false })

  expect(alive(other.pid)).toBe(true)
  expect(existsSync(join(folder, RUN_FILE))).toBe(false)
}, 20_000)
