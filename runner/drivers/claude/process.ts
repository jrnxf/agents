// The Claude Code process of a turn, in a process group of its own (runner
// spec 5.3). The runner can die in the middle of a turn, and no source says
// that the process of the SDK ends with its parent. So a later start of the
// runner ends the group that the driver gave out (runner spec 5.5).
//
// Claude Code 2.1.322 starts each shell of its Bash tool in a new session
// (setsid), and leaves the background jobs of a shell running after it
// exits (runner issue 06, the measure). The shell exits at once, so a job
// such as `sleep 300 &` is in no group of Claude Code and under no process
// of it. macOS also hides the environment of an Apple binary such as
// /bin/sleep from `ps -E`, so a mark in the environment cannot find it.
//
// So the driver gives Claude Code a shell of its own (`CLAUDE_CODE_SHELL`):
// a small script that writes the id of its process, which is the id of its
// session and group, to a record of the Claude Code process that started it
// (`$PPID`), and then runs the real shell in the same process. The end of a
// group also ends each process in a group of that record, and each process
// under one of them in the process tree.

import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

import type {
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk"

/** A Claude Code process that the driver started. */
export type SpawnedGroup = {
  /** The id of the process, which is the id of its group. */
  pgid: number
  /**
   * A time in ms at or before the start of the process, in whole seconds as
   * `ps -o lstart=` gives it. Each process of the group starts after it.
   */
  since: number
  /** Resolves when the process exited. */
  exited: Promise<void>
}

/**
 * The longest time that one call of the Bash tool can run: 10 minutes. A
 * background job starts inside the call of its shell, so it starts at most
 * this long after the last write to the record.
 */
export const bashTimeoutMs = 10 * 60_000

/**
 * The default folder of the shell records: one file for each Claude Code
 * process, named by its id. Each line is the id of a shell that it started.
 * The runner core passes a folder in its data folder in place of it.
 */
export function shellRecords(): string {
  const user = process.getuid?.() ?? "user"
  return join(tmpdir(), `agents-runner-shells-${user}`)
}

/**
 * Whether the records folder is safe to use: a real folder (not a link) of
 * the current user, which no group or other user can write. Another user
 * could otherwise swap the shell script, which Claude Code runs, or add an
 * id to a record. With `make`, it first makes the folder with mode 0700.
 */
export function trustRecords(records: string, { make = false } = {}): boolean {
  try {
    if (make) mkdirSync(records, { recursive: true, mode: 0o700 })
    const stat = lstatSync(records)
    const uid = process.getuid?.()
    return (
      stat.isDirectory() &&
      (uid === undefined || stat.uid === uid) &&
      (stat.mode & 0o077) === 0
    )
  } catch {
    return false
  }
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/** Whether the path is a file that the current user can run. */
function canRun(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * The shell that Claude Code would pick from the environment: the first of
 * `CLAUDE_CODE_SHELL`, `SHELL`, /bin/zsh and /bin/bash that names zsh or
 * bash and can run. Claude Code ignores a shell that does not work, so a
 * wrapper of it would break each Bash call. Null when none works.
 */
export function realShell(
  env: Record<string, string | undefined>,
): string | null {
  const candidates = [
    env["CLAUDE_CODE_SHELL"],
    env["SHELL"],
    "/bin/zsh",
    "/bin/bash",
  ]
  for (const shell of candidates) {
    if (shell === undefined || !/bash|zsh/.test(basename(shell))) continue
    if (canRun(shell)) return shell
  }
  return null
}

/**
 * Writes the shell script that records each shell of a Claude Code process
 * and runs `real` in its place. Its name is the name of the real shell,
 * because Claude Code reads the kind of shell from the path. The caller
 * checks the records folder first (`trustRecords`).
 */
export function shellWrapper(real: string, records: string): string {
  const hash = createHash("sha256").update(real).digest("hex").slice(0, 12)
  const folder = join(records, "bin", hash)
  const path = join(folder, basename(real).includes("bash") ? "bash" : "zsh")
  const script = [
    "#!/bin/sh",
    "# The agents runner records the session of this shell, to end what it",
    "# leaves running at the end of the turn. A failed write prints nothing",
    "# into the output of the command.",
    `{ printf '%s\\n' "$$" >> ${quote(records)}/"$PPID"; } 2>/dev/null`,
    `exec ${quote(real)} "$@"`,
    "",
  ].join("\n")
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const now = existsSync(path) ? readFileSync(path, "utf8") : null
  if (now !== script) {
    // A rename replaces the file in one step, so a Claude Code that runs
    // the script now never reads a half-written one.
    const temp = join(folder, `.${basename(path)}.${randomUUID()}`)
    writeFileSync(temp, script, { mode: 0o700 })
    renameSync(temp, path)
  }
  return path
}

/** Each reason that the driver gave no shell script, logged once. */
const warned = new Set<string>()

function warnOnce(log: (line: string) => void, line: string) {
  if (warned.has(line)) return
  warned.add(line)
  log(line)
}

/**
 * The `spawnClaudeCodeProcess` of the driver: it starts the process as the
 * leader of a new process group, so the id of the process is the id of the
 * group. `onGroup` gets the group before the SDK writes to the process.
 */
export function spawnInGroup(
  onGroup: (group: SpawnedGroup) => void,
  options: { records?: string; log?: (line: string) => void } = {},
): (options: SpawnOptions) => SpawnedProcess {
  const records = options.records ?? shellRecords()
  const log = options.log ?? ((line: string) => console.warn(line))
  return ({ command, args, cwd, env, signal }) => {
    const real = realShell(env)
    const safe = trustRecords(records, { make: true })
    // Without a script, Claude Code picks its own shell, and the background
    // jobs of a turn run on after it, as before the script.
    if (real === null) {
      warnOnce(
        log,
        "runner: no bash or zsh can run, so background shells are not recorded",
      )
    } else if (!safe) {
      warnOnce(
        log,
        `runner: the shell records folder ${records} is not private, so background shells are not recorded`,
      )
    }
    const shell = real !== null && safe ? shellWrapper(real, records) : null
    // The start of the process is after this time, at whole seconds.
    const since = Math.floor(Date.now() / 1_000) * 1_000
    // `detached` makes the child the leader of a new session and group.
    const child = spawn(command, args, {
      ...(cwd === undefined ? {} : { cwd }),
      env: shell === null ? env : { ...env, CLAUDE_CODE_SHELL: shell },
      stdio: ["pipe", "pipe", "inherit"],
      detached: true,
    })
    const { pid, stdin, stdout } = child
    if (stdin === null || stdout === null) {
      throw new Error("The Claude Code process has no pipes.")
    }
    if (pid !== undefined) {
      // A record of an older process with the same id names no shell of
      // this one.
      if (shell !== null) {
        writeFileSync(join(records, String(pid)), "", { mode: 0o600 })
      }
      const exited = new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve()
        else child.once("exit", () => resolve())
      })
      onGroup({ pgid: pid, since, exited })
    }
    // The SDK aborts the signal after its own grace time. The tools of the
    // process are in its group, so they end with it. The driver ends the
    // shells of the record when the process exited.
    const end = () => {
      if (pid !== undefined) killGroup(pid)
    }
    if (signal.aborted) end()
    else signal.addEventListener("abort", end, { once: true })
    child.once("exit", () => signal.removeEventListener("abort", end))
    return Object.assign(child, { stdin, stdout })
  }
}

/**
 * Removes each record whose Claude Code process no longer runs. The runner
 * calls it at start, after the restart rule ended what the records name.
 */
export function sweepShellRecords(records: string) {
  if (!trustRecords(records)) return
  for (const name of readdirSync(records)) {
    if (!/^\d+$/.test(name)) continue
    try {
      process.kill(Number(name), 0)
    } catch (error) {
      // EPERM: a process of another user has the id now. It still runs.
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        rmSync(join(records, name), { force: true })
      }
    }
  }
}

export function killGroup(pgid: number) {
  try {
    process.kill(-pgid, "SIGKILL")
  } catch {
    // The group is gone already.
  }
}

/**
 * Reads the start time of `ps -o lstart=` in the C locale, in ms, or null.
 */
export function parseStart(text: string): number | null {
  const at = Date.parse(text.trim())
  return Number.isNaN(at) ? null : at
}

type Row = { pid: number; ppid: number; pgid: number; startedAt: number }

async function processTable(): Promise<Row[]> {
  const ps = Bun.spawn(["ps", "-A", "-o", "pid=,ppid=,pgid=,stat=,lstart="], {
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, LC_ALL: "C" },
  })
  const text = await new Response(ps.stdout).text()
  await ps.exited
  const rows: Row[] = []
  for (const line of text.split("\n")) {
    const [pidText, ppidText, pgidText, stat, ...start] = line
      .trim()
      .split(/\s+/)
    const [pid, ppid, pgid] = [pidText, ppidText, pgidText].map(Number)
    if (pid === undefined || ppid === undefined || pgid === undefined) continue
    if (Number.isNaN(pid) || Number.isNaN(ppid) || Number.isNaN(pgid)) continue
    // A zombie has ended: only its parent has still to read its status.
    if (stat?.startsWith("Z")) continue
    const startedAt = parseStart(start.join(" "))
    if (startedAt === null) continue
    rows.push({ pid, ppid, pgid, startedAt })
  }
  return rows
}

/**
 * The time of the last boot, in ms at whole seconds, or null when it cannot
 * be read: `sysctl -n kern.boottime` on macOS, `btime` of /proc/stat on Linux.
 */
export async function bootedAt(): Promise<number | null> {
  if (process.platform === "linux") {
    try {
      const line = readFileSync("/proc/stat", "utf8").match(/^btime (\d+)$/m)
      return line?.[1] === undefined ? null : Number(line[1]) * 1_000
    } catch {
      return null
    }
  }
  const sysctl = Bun.spawn(["sysctl", "-n", "kern.boottime"], {
    stdout: "pipe",
    stderr: "ignore",
  })
  const text = await new Response(sysctl.stdout).text()
  await sysctl.exited
  const sec = text.match(/sec = (\d+)/)?.[1]
  return sec === undefined ? null : Number(sec) * 1_000
}

/** The ids of the shells in the record of a Claude Code process. */
function recordedShells(records: string, pgid: number): number[] {
  const path = join(records, String(pgid))
  if (!trustRecords(records) || !existsSync(path)) return []
  return readFileSync(path, "utf8")
    .split("\n")
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0)
}

/**
 * The latest start of a process that the agent can have left, with no time
 * of its end: the last write to its record (the start of its last shell),
 * or else `since`, plus the longest Bash call.
 */
function recordBound(records: string, pgid: number, since: number): number {
  const path = join(records, String(pgid))
  let last = since
  try {
    if (trustRecords(records)) last = Math.max(last, statSync(path).mtimeMs)
  } catch {
    // No record: Claude Code started no shell, or the driver gave no script.
  }
  return last + bashTimeoutMs
}

/**
 * The processes that the agent left. A root is a process in one of the
 * groups that started in `[since, until]`: a process that is older is not
 * the agent's, and a newer one took the id of a group that emptied. Each
 * process under a root in the process tree also counts, also in another
 * group and with no upper bound, so a later child of a job ends too.
 */
function members(
  groups: Set<number>,
  since: number,
  until: number,
  rows: Row[],
): number[] {
  const young = rows.filter((row) => row.startedAt >= since)
  const found = new Set(
    young
      .filter((row) => groups.has(row.pgid) && row.startedAt <= until)
      .map((row) => row.pid),
  )
  let grew = true
  while (grew) {
    grew = false
    for (const row of young) {
      if (!found.has(row.pid) && found.has(row.ppid)) {
        found.add(row.pid)
        grew = true
      }
    }
  }
  found.delete(process.pid)
  return [...found]
}

/**
 * Ends the process group of a Claude Code process, the group of each shell
 * in its record, and each process under them, and waits until each one is
 * gone. The leader may have exited already. It reads the tree before the
 * kill, because a child whose parent died moves to the init process. It
 * resolves with the ids that still ran at the deadline: an empty list when
 * all ended. Then it removes the record.
 *
 * It ends only the processes that `members` names (runner spec 5.5).
 * `until` is the latest start of a process of the agent: the exit of Claude
 * Code, or now while it runs. With none, it comes from the record. The
 * caller checks first that the start was after the last boot, and that no
 * other process has the id of the leader now: macOS reuses a process id.
 */
export async function endProcessGroup(
  pgid: number,
  options: {
    since?: number
    until?: number
    timeoutMs?: number
    records?: string
  } = {},
): Promise<number[]> {
  const deadline = Date.now() + (options.timeoutMs ?? 5_000)
  const since = options.since ?? 0
  const records = options.records ?? shellRecords()
  // `ps` gives whole seconds, rounded down.
  const until =
    Math.ceil((options.until ?? recordBound(records, pgid, since)) / 1_000) *
    1_000
  const groups = new Set([pgid, ...recordedShells(records, pgid)])
  let left = members(groups, since, until, await processTable())
  while (true) {
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL")
      } catch {
        // It ended already.
      }
    }
    // A process can start a child between the read and the kill.
    const rows = await processTable()
    const running = new Set(rows.map((row) => row.pid))
    const now = members(groups, since, until, rows)
    left = [...new Set([...left, ...now])].filter((pid) => running.has(pid))
    if (left.length === 0) {
      if (trustRecords(records)) {
        rmSync(join(records, String(pgid)), { force: true })
      }
      return left
    }
    if (Date.now() > deadline) return left
    await Bun.sleep(20)
  }
}
