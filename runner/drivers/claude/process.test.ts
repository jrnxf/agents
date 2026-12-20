// The process group of the Claude Code process, on real processes. A fake
// Claude Code starts two tool processes: one in its group, and one in a new
// session of its own, as a tool that calls setsid would.
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { recordingSink } from "../contract"
import { makeClaudeDriver } from "./driver"
import { fakeQuery, load } from "./fake-query"
import { endProcessGroup } from "./process"

const fakeClaude = `
import { spawn } from "node:child_process"
const same = spawn("sleep", ["300"], { stdio: "ignore" })
const own = spawn("sleep", ["300"], { stdio: "ignore", detached: true })
console.log(JSON.stringify({ same: same.pid, own: own.pid }))
setInterval(() => {}, 1000)
`

// A fake Claude Code whose Bash tool runs a background job, as Claude Code
// 2.1.322 does: the shell leads a new session and exits at once, and so does
// Claude Code.
const fakeClaudeWithShell = `
import { spawn } from "node:child_process"
const shell = process.env.CLAUDE_CODE_SHELL ?? "/bin/sh"
const bash = spawn(shell, ["-c", "sleep 300 >/dev/null 2>&1 & echo $!"], {
  stdio: ["ignore", "pipe", "ignore"],
  detached: true,
})
let out = ""
bash.stdout.on("data", (chunk) => (out += chunk))
bash.once("exit", () => console.log(JSON.stringify({ job: Number(out) })))
`

async function ps(pid: number): Promise<string> {
  const run = Bun.spawn(["ps", "-o", "pgid=,stat=", "-p", String(pid)], {
    stdout: "pipe",
    stderr: "ignore",
  })
  const text = await new Response(run.stdout).text()
  await run.exited
  return text.trim()
}

const running = async (pid: number) => {
  const row = await ps(pid)
  return row !== "" && !row.split(/\s+/)[1]?.startsWith("Z")
}

// Bug: a kill of the group of a cut turn leaves a tool process of Claude
// Code running, so it writes to the folder of the thread after a restart.
test("a tool process lives on after its process group is killed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-group-"))
  const script = join(dir, "claude.ts")
  writeFileSync(script, fakeClaude)
  const record = recordingSink()
  const fake = fakeQuery([{ messages: load("text"), holdAt: 0 }])
  const driver = makeClaudeDriver({
    sink: record.sink,
    cwd: dir,
    options: () => ({}),
    query: fake.query,
    records: dir,
  })
  const pids: number[] = []
  try {
    await driver.start("turn-1", { id: "d1", text: "Run it." })
    await fake.held()
    // The SDK starts Claude Code through the function of the driver.
    const spawn = fake.calls[0]?.options.spawnClaudeCodeProcess
    if (spawn === undefined) throw new Error("The driver passed no spawn.")
    const child = spawn({
      command: process.execPath,
      args: [script],
      cwd: dir,
      env: { ...process.env },
      signal: new AbortController().signal,
    })
    const line = await new Promise<string>((resolve) =>
      child.stdout.once("data", (chunk: Buffer) => resolve(String(chunk))),
    )
    const tools = JSON.parse(line) as { same: number; own: number }
    const pgid = record.calls.find((call) => call.kind === "process")
    if (pgid?.kind !== "process") throw new Error("The driver gave no group.")
    pids.push(pgid.pid, tools.same, tools.own)

    // The id names a running group: Claude Code leads it, and the first
    // tool is in it.
    expect((await ps(pgid.pid)).split(/\s+/)[0]).toBe(String(pgid.pid))
    expect((await ps(tools.same)).split(/\s+/)[0]).toBe(String(pgid.pid))

    expect(await endProcessGroup(pgid.pid, { records: dir })).toEqual([])
    for (const pid of pids) expect(await running(pid)).toBe(false)
  } finally {
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {
        // It ended.
      }
    }
    await driver.stop("turn-1")
    await record.ended("turn-1")
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)

// Bug: the stop of a turn resolves while its Claude Code process still
// runs, so a new driver of the thread resumes the session beside it.
test("a stopped turn ends while its process still runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-stop-"))
  const record = recordingSink()
  const fake = fakeQuery([{ messages: load("text"), holdAt: 0 }])
  const driver = makeClaudeDriver({
    sink: record.sink,
    cwd: dir,
    options: () => ({}),
    query: fake.query,
    exitGraceMs: 50,
    records: dir,
  })
  await driver.start("turn-1", { id: "d1", text: "Run it." })
  await fake.held()
  const spawn = fake.calls[0]?.options.spawnClaudeCodeProcess
  if (spawn === undefined) throw new Error("The driver passed no spawn.")
  // A Claude Code that does not exit when its input closes.
  spawn({
    command: "sleep",
    args: ["300"],
    env: { ...process.env },
    signal: new AbortController().signal,
  })
  const group = record.calls.find((call) => call.kind === "process")
  if (group?.kind !== "process") throw new Error("The driver gave no group.")
  const { pid } = group
  try {
    await driver.stop("turn-1")
    expect(record.endsOf("turn-1")).toHaveLength(1)
    expect(await running(pid)).toBe(false)
  } finally {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // It ended.
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

// Bug: Claude Code exits at the end of the turn, and the background job of
// its Bash tool runs on with the parent 1, in no group of Claude Code.
test("a background shell of a Claude Code that exited still runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-shell-"))
  const script = join(dir, "claude.ts")
  writeFileSync(script, fakeClaudeWithShell)
  const record = recordingSink()
  const fake = fakeQuery([{ messages: load("text"), holdAt: 0 }])
  const driver = makeClaudeDriver({
    sink: record.sink,
    cwd: dir,
    options: () => ({}),
    query: fake.query,
    records: dir,
  })
  let job = 0
  try {
    await driver.start("turn-1", { id: "d1", text: "Run it." })
    await fake.held()
    const spawn = fake.calls[0]?.options.spawnClaudeCodeProcess
    if (spawn === undefined) throw new Error("The driver passed no spawn.")
    const child = spawn({
      command: process.execPath,
      args: [script],
      cwd: dir,
      env: { ...process.env },
      signal: new AbortController().signal,
    })
    const line = await new Promise<string>((resolve) =>
      child.stdout.once("data", (chunk: Buffer) => resolve(String(chunk))),
    )
    job = (JSON.parse(line) as { job: number }).job
    await new Promise((resolve) => child.once("exit", resolve))
    expect(await running(job)).toBe(true)

    const diag = Bun.spawnSync(
      [
        "sh",
        "-c",
        `echo now=$(date -u +%s.%N); echo since; grep btime /proc/stat; ls -laR ${dir}; for f in ${dir}/[0-9]*/*; do echo "$f: $(cat "$f")"; done; readlink -f /bin/sh; echo shell=$SHELL; LC_ALL=C TZ=UTC ps -o pid,ppid,pgid,stat,lstart -p ${job}; ps --version`,
      ],
      { env: { ...process.env } },
    )
    console.error(
      "DIAG",
      String(diag.stdout),
      String(diag.stderr),
      JSON.stringify(record.calls.filter((c) => c.kind === "process")),
    )
    await driver.stop("turn-1")
    expect(await running(job)).toBe(false)
  } finally {
    try {
      if (job > 0) process.kill(job, "SIGKILL")
    } catch {
      // It ended.
    }
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
