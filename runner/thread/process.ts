// The agent processes of the runner (runner spec 5.5). A driver gives the
// process group id of its agent process. The thread host keeps it with the
// start time of that process. macOS reuses a process id, so a later start
// ends a group only when no other process has that id now, and only the
// processes that started at or after the kept start time: the id alone can
// name a process of the owner.
import { endProcessGroup, parseStart } from "../drivers/claude/process"

import type { AgentProcess } from "../store/store"

/** What the runner asks of the processes of the Mac. Tests pass a fake. */
export type ProcessTable = {
  /**
   * The start time of a process, in ms, or null when no process has that id.
   * The check before an end reads it from the same source, with the same
   * rounding, as the time that the thread host kept.
   */
  startedAt(pid: number): Promise<number | null>
  /**
   * Ends what an agent process leaves: its group, each shell group that it
   * started (`runner/drivers/claude/process.ts`) and each process under
   * them, also when the leader exited. It ends only processes that started
   * at or after the kept start time, and waits until each one is gone.
   */
  end(kept: AgentProcess): Promise<void>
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
  return text === "" ? null : parseStart(text)
}

export const systemProcesses: ProcessTable = {
  startedAt: psStartedAt,
  async end(kept) {
    const left = await endProcessGroup(kept.group, { since: kept.startedAt })
    if (left.length > 0) {
      throw new Error(
        `The processes ${left.join(", ")} of group ${kept.group} still run.`,
      )
    }
  },
}

/**
 * Ends what a kept agent process leaves, unless another process has its id
 * now. The leader may have exited: its background shells can still run
 * (runner issue 06, the measure). It resolves with true when it ended them.
 */
export async function endIfSame(
  processes: ProcessTable,
  kept: AgentProcess,
): Promise<boolean> {
  const startedAt = await processes.startedAt(kept.group)
  if (startedAt !== null && startedAt !== kept.startedAt) return false
  await processes.end(kept)
  return true
}
