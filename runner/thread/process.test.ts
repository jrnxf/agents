// The end of a kept agent process, on real processes (runner spec 5.5). Each
// test makes a group whose leader exited while a member runs on, as a
// background job of the owner does. Each kept row below must leave it be.
import { afterEach, expect, test } from "bun:test"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { parseStart, realShell, shellWrapper } from "../drivers/claude/process"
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

/**
 * A group whose leader exited, and the member that still runs in it.
 *
 * It reads the output of the leader to its end before it reads the id. An
 * `exit` event can come before the stdout data (2 of 9000 runs in the
 * review of PR 600). A helper that read the id at `exit` then got
 * `Number("")`, which is 0, and the cleanup sent its signal to process 0:
 * the process group of the test runner.
 */
async function orphanGroup(): Promise<{ group: number; member: number }> {
  const leader = Bun.spawn(
    ["/bin/sh", "-c", "sleep 60 >/dev/null 2>&1 & echo $!"],
    { stdio: ["ignore", "pipe", "ignore"], detached: true },
  )
  const out = await new Response(leader.stdout).text()
  await leader.exited
  const member = Number(out)
  // A signal to 0 or a negative id reaches a whole process group.
  if (!Number.isInteger(member) || member <= 0) {
    throw new Error(`The leader gave no member id: ${JSON.stringify(out)}.`)
  }
  pids.push(member)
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

// Bug: the end counted each process of a group with the kept id, also one
// that started before the kept start time, as a row that holds a later
// start than its group can name it.
test("a process older than the agent outlives its end", async () => {
  const processes = makeSystemProcesses(records())
  const { group, member } = await orphanGroup()
  // `ps` gives whole seconds, and a read on Linux can be 1 second early
  // (`startSlackMs`): the agent starts 2 seconds later.
  await Bun.sleep(2_100)
  const kept = { group, startedAt: second(Date.now()) }
  await endIfSame(processes, kept, { until: Date.now() })
  expect(runs(member)).toBe(true)
}, 15_000)

// Bug: each recorded shell id counted up to the end of the turn. A shell of
// a Bash call exits at once and frees its id. An owner process that took
// the id later in the turn, as the leader of its group, got SIGKILL with
// its tree.
test("a reused shell id kills an owner process in the same turn", async () => {
  const folder = records()
  const processes = makeSystemProcesses(folder)
  const real = realShell(process.env)
  if (real === null) throw new Error("No bash or zsh can run.")
  const wrapper = shellWrapper(real, folder)
  const since = second(Date.now())

  // A fake Claude Code runs one Bash call through the shell script, which
  // records the shell and its start, and the shell exits.
  const claude = Bun.spawn(
    ["/bin/sh", "-c", 'read go; "$0" -c true', wrapper],
    { stdio: ["pipe", "ignore", "ignore"], detached: true },
  )
  const group = claude.pid
  mkdirSync(join(folder, String(group)), { mode: 0o700 })
  claude.stdin.write("go\n")
  await claude.stdin.end()
  await claude.exited
  const [shell] = await Array.fromAsync(
    new Bun.Glob("*").scan(join(folder, String(group))),
  )
  if (shell === undefined) throw new Error("The script recorded no shell.")
  const at = join(folder, String(group))
  expect(parseStart(readFileSync(join(at, shell), "utf8"))).not.toBeNull()

  // Later in the turn, an owner process leads a group with the id of the
  // shell. The test cannot pick a process id, so it gives the record the id
  // of the owner group: the record still holds the start of the shell. A
  // start within `startSlackMs` of the shell counts as the shell, and a
  // read on Linux can be 1 second early, so the owner starts 3s later.
  await Bun.sleep(3_100)
  const owner = Bun.spawn(["/bin/sh", "-c", "sleep 60 & wait"], {
    stdio: ["ignore", "ignore", "ignore"],
    detached: true,
  })
  const leader = owner.pid
  // The minus sign ends the whole owner group after the test.
  pids.push(-leader)
  renameSync(join(at, shell), join(at, String(leader)))

  expect(
    await endIfSame(
      processes,
      { group, startedAt: since },
      { until: Date.now() },
    ),
  ).toBe(true)
  expect(runs(leader)).toBe(true)
}, 15_000)

/** A start time as the shell script writes it: `ps -o lstart=` in UTC. */
function lstart(ms: number): string {
  return new Date(ms)
    .toUTCString()
    .replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$1 $3 $2 $5 $4")
}

// Bug risk: a recorded shell id that no process holds counted with no upper
// bound, or from the start of the agent in place of the start of the shell.
// At a restart, with no known end of the agent, a shell record then killed
// each owner group whose leader exited and whose id matched the record.
test("an old shell record kills an owner group at a restart", async () => {
  const folder = records()
  // The boot rule would keep the member by itself on a host that booted in
  // the last hours, so the test sets the boot far back.
  const processes = { ...makeSystemProcesses(folder), bootedAt: async () => 0 }
  const { group, member } = await orphanGroup()

  // The kept agent exited: its id runs no process.
  const gone = Bun.spawn(["/bin/sh", "-c", "true"], {
    stdio: ["ignore", "ignore", "ignore"],
  })
  await gone.exited
  const agent = gone.pid
  expect(await processes.startedAt(agent)).toBeNull()

  // A shell of that agent had the id of the owner group 3 hours ago, past
  // its longest life of 2 hours.
  const threeHoursAgo = second(Date.now() - 3 * 3_600_000)
  const at = join(folder, String(agent))
  mkdirSync(at, { mode: 0o700 })
  writeFileSync(join(at, String(group)), `${lstart(threeHoursAgo)}\n`)
  expect(parseStart(lstart(threeHoursAgo))).toBe(threeHoursAgo)

  await endIfSame(processes, { group: agent, startedAt: threeHoursAgo })
  expect(runs(member)).toBe(true)

  // An agent from 30 minutes ago, whose shell had the id 1 hour after the
  // owner group started. That shell cannot have started the group, so the
  // span of the shell starts at the shell, not at the agent.
  const halfHourAgo = second(Date.now() - 1_800_000)
  const hourLater = second(Date.now() + 3_600_000)
  mkdirSync(at, { recursive: true, mode: 0o700 })
  writeFileSync(join(at, String(group)), `${lstart(hourLater)}\n`)
  await endIfSame(processes, { group: agent, startedAt: halfHourAgo })
  expect(runs(member)).toBe(true)
}, 15_000)
