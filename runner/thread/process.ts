// The agent processes of the runner (runner spec 5.5). A driver gives the
// process group id of its agent process. The thread host keeps it with the
// start time of that process. macOS reuses a process id, so a later start
// ends a group only when a process with that id still runs and its start
// time matches: the id alone can name a process of the owner.
import { endProcessGroup } from "../drivers/claude/process"

import type { AgentProcess } from "../store/store"

/** What the runner asks of the processes of the Mac. Tests pass a fake. */
export type ProcessTable = {
  /**
   * The start time of a process, in ms, or null when no process has that id.
   * The check before an end reads it from the same source, with the same
   * rounding, as the time that the thread host kept.
   */
  startedAt(pid: number): Promise<number | null>
  /** Ends a process group and each process under it, and waits until each one is gone. */
  end(group: number): Promise<void>
}

/**
 * The start time from `ps -o lstart=`, which gives whole seconds on macOS
 * and on Linux. The C locale keeps the format that `Date.parse` reads.
 */
async function psStartedAt(pid: number): Promise<number | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null
  const ps = Bun.spawn(["ps", "-o", "lstart=", "-p", String(pid)], {
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, LC_ALL: "C" },
  })
  const text = (await new Response(ps.stdout).text()).trim()
  await ps.exited
  if (text === "") return null
  const at = Date.parse(text)
  return Number.isNaN(at) ? null : at
}

export const systemProcesses: ProcessTable = {
  startedAt: psStartedAt,
  async end(group) {
    const left = await endProcessGroup(group)
    if (left.length > 0) {
      throw new Error(
        `The processes ${left.join(", ")} of group ${group} still run.`,
      )
    }
  },
}

/**
 * Ends a group that the thread host kept, only when its leader still runs
 * with the start time that the host kept. It resolves with true when it
 * ended the group.
 */
export async function endIfSame(
  processes: ProcessTable,
  kept: AgentProcess,
): Promise<boolean> {
  const startedAt = await processes.startedAt(kept.group)
  if (startedAt === null || startedAt !== kept.startedAt) return false
  await processes.end(kept.group)
  return true
}
