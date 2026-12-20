// The end of a kept agent process, on real processes (runner spec 5.5). Each
// test makes a group whose leader exited while a member runs on, as a
// background job of the owner does. Each kept row below must leave it be.
import { afterEach, expect, test } from "bun:test"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { endIfSame, makeSystemProcesses } from "./process"

const folders: string[] = []
const pids: number[] = []

afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      // It ended.
    }
  }
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

/** A private records folder, so no test touches the folder of a runner. */
function records(): string {
  const folder = mkdtempSync(join(tmpdir(), "runner-shells-"))
  folders.push(folder)
  return folder
}

/** A group whose leader exited, and the member that still runs in it. */
async function orphanGroup(): Promise<{ group: number; member: number }> {
  const leader = spawn(
    "/bin/sh",
    ["-c", "sleep 60 >/dev/null 2>&1 & echo $!"],
    {
      stdio: ["ignore", "pipe", "ignore"],
      detached: true,
    },
  )
  let out = ""
  leader.stdout.on("data", (chunk: Buffer) => (out += String(chunk)))
  await new Promise((resolve) => leader.once("exit", resolve))
  const member = Number(out)
  pids.push(member)
  if (leader.pid === undefined) throw new Error("The leader did not start.")
  return { group: leader.pid, member }
}

const runs = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const second = (ms: number) => Math.floor(ms / 1_000) * 1_000

// Bug: the end went ahead when no process had the kept id, and counted each
// process that started after the kept time. A stale row (from a day ago, or
// from before a reboot) then killed an owner process that reused the id.
test("a stale group row kills an owner process", async () => {
  const folder = records()
  const processes = makeSystemProcesses(folder)
  const { group, member } = await orphanGroup()
  expect(await processes.startedAt(group)).toBeNull()

  const dayAgo = second(Date.now() - 86_400_000)
  await endIfSame(processes, { group, startedAt: dayAgo })
  expect(runs(member)).toBe(true)

  // A row from 5 minutes ago, with a boot 1 minute ago. The upper bound of
  // the row still covers the member, so only the boot rule keeps it.
  const rebooted = {
    ...processes,
    bootedAt: async () => second(Date.now() - 60_000),
  }
  const before = { group, startedAt: second(Date.now() - 300_000) }
  await endIfSame(rebooted, before)
  expect(runs(member)).toBe(true)
}, 15_000)

// Bug: a recorded group can hold a process that is older than the agent,
// such as an owner process whose group took a freed id.
test("a process older than the agent outlives its end", async () => {
  const processes = makeSystemProcesses(records())
  const { group, member } = await orphanGroup()
  // `ps` gives whole seconds: the agent starts in a later second.
  await Bun.sleep(1_100)
  const kept = { group, startedAt: second(Date.now()) }
  await endIfSame(processes, kept, { until: Date.now() })
  expect(runs(member)).toBe(true)
}, 15_000)
