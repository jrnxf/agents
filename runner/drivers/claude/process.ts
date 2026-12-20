// The Claude Code process of a turn, in a process group of its own (runner
// spec 5.3). The runner can die in the middle of a turn, and no source says
// that the process of the SDK ends with its parent. So a later start of the
// runner ends the group that the driver gave out (runner spec 5.5).
//
// A tool of Claude Code can start a process in a new group or session of its
// own, and no source says that the Bash tool keeps its children in the group
// of Claude Code. So the end of a group also walks the process tree from its
// leader and ends each process under it.

import { spawn } from "node:child_process"

import type {
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk"

/** A Claude Code process that the driver started. */
export type SpawnedGroup = {
  /** The id of the process, which is the id of its group. */
  pgid: number
  /** Resolves when the process exited. */
  exited: Promise<void>
}

/**
 * The `spawnClaudeCodeProcess` of the driver: it starts the process as the
 * leader of a new process group, so the id of the process is the id of the
 * group. `onGroup` gets the group before the SDK writes to the process.
 */
export function spawnInGroup(
  onGroup: (group: SpawnedGroup) => void,
): (options: SpawnOptions) => SpawnedProcess {
  return ({ command, args, cwd, env, signal }) => {
    // `detached` makes the child the leader of a new session and group.
    const child = spawn(command, args, {
      ...(cwd === undefined ? {} : { cwd }),
      env,
      stdio: ["pipe", "pipe", "inherit"],
      detached: true,
    })
    const { pid, stdin, stdout } = child
    if (stdin === null || stdout === null) {
      throw new Error("The Claude Code process has no pipes.")
    }
    if (pid !== undefined) {
      const exited = new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) resolve()
        else child.once("exit", () => resolve())
      })
      onGroup({ pgid: pid, exited })
    }
    // The SDK aborts the signal after its own grace time. The tools of the
    // process are in its group, so they end with it.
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

type Row = { pid: number; ppid: number; pgid: number }

async function processTable(): Promise<Row[]> {
  const ps = Bun.spawn(["ps", "-A", "-o", "pid=,ppid=,pgid=,stat="], {
    stdout: "pipe",
    stderr: "ignore",
  })
  const text = await new Response(ps.stdout).text()
  await ps.exited
  const rows: Row[] = []
  for (const line of text.split("\n")) {
    const [pidText, ppidText, pgidText, stat] = line.trim().split(/\s+/)
    const [pid, ppid, pgid] = [pidText, ppidText, pgidText].map(Number)
    if (pid === undefined || ppid === undefined || pgid === undefined) continue
    if (Number.isNaN(pid) || Number.isNaN(ppid) || Number.isNaN(pgid)) continue
    // A zombie has ended: only its parent has still to read its status.
    if (stat?.startsWith("Z")) continue
    rows.push({ pid, ppid, pgid })
  }
  return rows
}

/**
 * The processes of a group, and each process under one of them in the
 * process tree, also in another group.
 */
function members(pgid: number, rows: Row[]): number[] {
  const found = new Set(rows.filter((r) => r.pgid === pgid).map((r) => r.pid))
  let grew = true
  while (grew) {
    grew = false
    for (const row of rows) {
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
 * Ends the process group of a Claude Code process and each process under
 * it, and waits until each one is gone. It reads the tree before the kill,
 * because a child whose parent died moves to the init process. It resolves
 * with the ids that still ran at the deadline: an empty list when all ended.
 *
 * The caller checks first that the group is the one it started: macOS reuses
 * a process id (runner spec 5.5).
 */
export async function endProcessGroup(
  pgid: number,
  options: { timeoutMs?: number } = {},
): Promise<number[]> {
  const deadline = Date.now() + (options.timeoutMs ?? 5_000)
  let left = members(pgid, await processTable())
  while (true) {
    killGroup(pgid)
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
    const now = members(pgid, rows)
    left = [...new Set([...left, ...now])].filter((pid) => running.has(pid))
    if (left.length === 0 || Date.now() > deadline) return left
    await Bun.sleep(20)
  }
}
