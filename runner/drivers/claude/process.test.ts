// The process group of the Claude Code process, on real processes. A fake
// Claude Code starts two tool processes: one in its group, and one in a new
// session of its own, as a tool that calls setsid would.
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { canStartScope } from "../../system/scope"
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
    projectSettings: () => true,
    dataFolder: dir,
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

    // A thread with no sandbox can write a scope file, and macOS has no
    // systemctl to ask, so the end must go on without it (issue 25).
    if (process.platform !== "linux") {
      const unit = "agents-runner-00000000-0000-0000-0000-000000000000.scope"
      writeFileSync(join(dir, String(pgid.pid), "scope"), unit)
    }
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
    projectSettings: () => true,
    dataFolder: dir,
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
    projectSettings: () => true,
    dataFolder: dir,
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

// A fake Claude Code whose Bash tool runs a job that calls setsid(), as the
// live check of issue 20 did: the job leads a session of its own, and its
// parent exits.
const fakeClaudeWithSetsid = `
import { spawn } from "node:child_process"
const shell = process.env.CLAUDE_CODE_SHELL ?? "/bin/sh"
const job = "perl -MPOSIX -e 'POSIX::setsid(); exec \\"/bin/sleep\\", \\"300\\"'"
const bash = spawn(shell, ["-c", job + " >/dev/null 2>&1 & echo $!"], {
  stdio: ["ignore", "pipe", "ignore"],
  detached: true,
})
let out = ""
bash.stdout.on("data", (chunk) => (out += chunk))
bash.once("exit", () =>
  console.log(JSON.stringify({ job: Number(out), claude: process.pid })),
)
`

// Bug: a job that calls setsid() is in no group of a shell and under no
// process of it, so it ran on after its turn (issue 22). A process that has
// another file on the same descriptor, or the mark on another descriptor,
// is not the agent's and runs on.
test("a background process that calls setsid ends with its turn", async () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-setsid-"))
  const script = join(dir, "claude.ts")
  writeFileSync(script, fakeClaudeWithSetsid)
  writeFileSync(join(dir, "other"), "")
  const record = recordingSink()
  const fake = fakeQuery([{ messages: load("text"), holdAt: 0 }])
  const driver = makeClaudeDriver({
    sink: record.sink,
    cwd: dir,
    projectSettings: () => true,
    options: () => ({}),
    query: fake.query,
    records: dir,
    dataFolder: dir,
  })
  const pids: number[] = []
  const outside = async (open: string) => {
    const run = Bun.spawn(
      [
        "sh",
        "-c",
        `${open}; perl -MPOSIX -e 'POSIX::setsid(); exec "/bin/sleep", "300"' >/dev/null 2>&1 & echo $!`,
      ],
      { cwd: dir, stdout: "pipe", stderr: "ignore" },
    )
    const pid = Number(await new Response(run.stdout).text())
    pids.push(pid)
    return pid
  }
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
    const exited = new Promise((resolve) => child.once("exit", resolve))
    const line = await new Promise<string>((resolve) =>
      child.stdout.once("data", (chunk: Buffer) => resolve(String(chunk))),
    )
    const { job, claude } = JSON.parse(line) as { job: number; claude: number }
    pids.push(job)
    const otherFile = await outside("exec 9<other")
    const otherFd = await outside(`exec 7<${claude}/mark`)
    await exited
    // Perl takes a moment to load before it calls setsid().
    while ((await ps(job)).split(/\s+/)[0] !== String(job)) await Bun.sleep(20)
    expect(await running(job)).toBe(true)

    await driver.stop("turn-1")
    expect(await running(job)).toBe(false)
    expect(await running(otherFile)).toBe(true)
    expect(await running(otherFd)).toBe(true)
  } finally {
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {
        // It ended.
      }
    }
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)

// A job that closes descriptor 9, leaves through a double fork and calls
// setsid(): no record, no mark and no walk of the tree finds it (the
// measure of runner issue 25). It writes its id to a file before it sleeps.
const scopeJob = `
use POSIX;
POSIX::close(9);
exit if fork;
POSIX::setsid();
exit if fork;
open(my $f, ">", "$ENV{JOB_PID}.part") or die;
print $f $$;
close($f);
rename("$ENV{JOB_PID}.part", $ENV{JOB_PID});
exec "/bin/sleep", "300";
`

const fakeClaudeWithScopeJob = `
import { spawn } from "node:child_process"
const shell = process.env.CLAUDE_CODE_SHELL ?? "/bin/sh"
const bash = spawn(shell, ["-c", "perl job.pl >/dev/null 2>&1 &"], {
  stdio: "ignore",
  detached: true,
})
bash.once("exit", () => console.log("started"))
`

// Bug: on Linux, a job that closes its descriptors and calls setsid() in a
// double fork ran on after its turn ended (issue 25).
test.skipIf(process.platform !== "linux" || !canStartScope())(
  "on Linux, a job that closes its descriptors and leaves in a double fork ends with its turn",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "claude-scope-"))
    const script = join(dir, "claude.ts")
    writeFileSync(script, fakeClaudeWithScopeJob)
    writeFileSync(join(dir, "job.pl"), scopeJob)
    const pidFile = join(dir, "job.pid")
    const record = recordingSink()
    const fake = fakeQuery([{ messages: load("text"), holdAt: 0 }])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: dir,
      options: () => ({}),
      query: fake.query,
      records: dir,
      dataFolder: dir,
      projectSettings: () => true,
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
        env: { ...process.env, JOB_PID: pidFile },
        signal: new AbortController().signal,
      })
      await new Promise((resolve) => child.once("exit", resolve))
      while (!(await Bun.file(pidFile).exists())) await Bun.sleep(20)
      job = Number(await Bun.file(pidFile).text())
      expect(await running(job)).toBe(true)

      await driver.stop("turn-1")
      expect(await running(job)).toBe(false)
    } finally {
      if (job > 0) {
        try {
          process.kill(job, "SIGKILL")
        } catch {
          // It ended.
        }
      }
      rmSync(dir, { recursive: true, force: true })
    }
  },
  15_000,
)
