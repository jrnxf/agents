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
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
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
 * The folder of the shell records: one file for each Claude Code process,
 * named by its id. Each line is the id of a shell that it started.
 */
export function shellRecords(): string {
  const user = process.getuid?.() ?? "user"
  return join(tmpdir(), `agents-runner-shells-${user}`)
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`

/**
 * The shell that Claude Code would pick from the environment: the first of
 * `CLAUDE_CODE_SHELL` and `SHELL` that names zsh or bash.
 */
function realShell(env: Record<string, string | undefined>): string {
  for (const shell of [env["CLAUDE_CODE_SHELL"], env["SHELL"]]) {
    if (shell !== undefined && /bash|zsh/.test(shell)) return shell
  }
  return existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash"
}

/**
 * Writes the shell script that records each shell of a Claude Code process
 * and runs `real` in its place. Its name is the name of the real shell,
 * because Claude Code reads the kind of shell from the path.
 */
export function shellWrapper(real: string, records = shellRecords()): string {
  const hash = createHash("sha256").update(real).digest("hex").slice(0, 12)
  const folder = join(records, "bin", hash)
  const path = join(folder, basename(real).includes("bash") ? "bash" : "zsh")
  const script = [
    "#!/bin/sh",
    "# The agents runner records the session of this shell, to end what it",
    "# leaves running at the end of the turn.",
    `printf '%s\\n' "$$" >> ${quote(records)}/"$PPID" 2>/dev/null`,
    `exec ${quote(real)} "$@"`,
    "",
  ].join("\n")
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const now = existsSync(path) ? readFileSync(path, "utf8") : null
  if (now !== script) writeFileSync(path, script, { mode: 0o700 })
  return path
}

/**
 * The `spawnClaudeCodeProcess` of the driver: it starts the process as the
 * leader of a new process group, so the id of the process is the id of the
 * group. `onGroup` gets the group before the SDK writes to the process.
 */
export function spawnInGroup(
  onGroup: (group: SpawnedGroup) => void,
  records = shellRecords(),
): (options: SpawnOptions) => SpawnedProcess {
  return ({ command, args, cwd, env, signal }) => {
    const shell = shellWrapper(realShell(env), records)
    // The start of the process is after this time, at whole seconds.
    const since = Math.floor(Date.now() / 1_000) * 1_000
    // `detached` makes the child the leader of a new session and group.
    const child = spawn(command, args, {
      ...(cwd === undefined ? {} : { cwd }),
      env: { ...env, CLAUDE_CODE_SHELL: shell },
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
      writeFileSync(join(records, String(pid)), "", { mode: 0o600 })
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

/** The ids of the shells in the record of a Claude Code process. */
function recordedShells(records: string, pgid: number): number[] {
  const path = join(records, String(pgid))
  if (!existsSync(path)) return []
  return readFileSync(path, "utf8")
    .split("\n")
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0)
}

/**
 * The processes of the groups, and each process under one of them in the
 * process tree, also in another group. Only processes that started at or
 * after `since` count: a process that is older than the agent is not its own.
 */
function members(groups: Set<number>, since: number, rows: Row[]): number[] {
  const young = rows.filter((row) => row.startedAt >= since)
  const found = new Set(
    young.filter((row) => groups.has(row.pgid)).map((row) => row.pid),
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
 * It ends only processes that started at or after `since`. The caller
 * checks first that no other process has the id of the leader now: macOS
 * reuses a process id (runner spec 5.5). A group id stays taken while a
 * process of the group runs, so a member of the group is its own.
 */
export async function endProcessGroup(
  pgid: number,
  options: { since?: number; timeoutMs?: number; records?: string } = {},
): Promise<number[]> {
  const deadline = Date.now() + (options.timeoutMs ?? 5_000)
  const since = options.since ?? 0
  const records = options.records ?? shellRecords()
  const groups = new Set([pgid, ...recordedShells(records, pgid)])
  let left = members(groups, since, await processTable())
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
    const now = members(groups, since, rows)
    left = [...new Set([...left, ...now])].filter((pid) => running.has(pid))
    if (left.length === 0) {
      rmSync(join(records, String(pgid)), { force: true })
      return left
    }
    if (Date.now() > deadline) return left
    await Bun.sleep(20)
  }
}
