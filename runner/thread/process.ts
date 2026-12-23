// The agent processes of the runner (runner spec 5.5). A driver gives the
// process group id of its agent process. The thread host keeps it with the
// start time of that process. macOS reuses a process id, so the id alone can
// name a process of the owner. So an end never runs for a process that
// started before the last boot, and never when another process has the id
// now. It ends only the processes that started between the kept start time
// and the latest start of a process of the agent, and in a shell group only
// those that started while the id was that shell's.
import {
  bootedAt,
  endProcessGroup,
  parseStart,
  psEnv,
  sameStart,
  shellRecords,
} from "../drivers/claude/process"
import { systemTool } from "../system/tools"

import type { AgentProcess } from "../store/store"

/** What the runner asks of the processes of the Mac. Tests pass a fake. */
export type ProcessTable = {
  /**
   * The start time of a process, in ms, or null when no process has that id.
   * The check before an end reads it from the same source, with the same
   * rounding, as the time that the thread host kept. On Linux two reads
   * can still differ by `startSlackMs`, so the check allows that much.
   */
  startedAt(pid: number): Promise<number | null>
  /** The time of the last boot, in ms, or null when it cannot be read. */
  bootedAt(): Promise<number | null>
  /**
   * Ends what an agent process leaves: its group, each shell group that it
   * started (`runner/drivers/claude/process.ts`) and each process under
   * them, also when the leader exited. In the group of the agent, it ends
   * only the processes that started between the kept start time and
   * `until`. In a shell group, it ends only the processes that started
   * while the id was that shell's (`runner/drivers/claude/process.ts`).
   * It also ends the processes under them, and waits until each one is
   * gone. With `until` null, the bound comes from the shell record.
   */
  end(kept: AgentProcess, until: number | null): Promise<void>
}

/**
 * The start time from `ps -o lstart=`, which gives whole seconds on macOS
 * and on Linux, in the C locale and in UTC (`psEnv`).
 */
async function psStartedAt(pid: number): Promise<number | null> {
  if (!Number.isInteger(pid) || pid <= 0) return null
  const ps = Bun.spawn([systemTool("ps"), "-o", "lstart=", "-p", String(pid)], {
    stdout: "pipe",
    stderr: "ignore",
    env: psEnv(),
  })
  const text = (await new Response(ps.stdout).text()).trim()
  await ps.exited
  return text === "" ? null : parseStart(text)
}

/** The processes of the Mac, with the shell records in `records`. */
export function makeSystemProcesses(records = shellRecords()): ProcessTable {
  return {
    startedAt: psStartedAt,
    bootedAt,
    async end(kept, until) {
      const left = await endProcessGroup(kept.group, {
        since: kept.startedAt,
        records,
        ...(until === null ? {} : { until }),
      })
      if (left.length > 0) {
        throw new Error(
          `The processes ${left.join(", ")} of group ${kept.group} still run.`,
        )
      }
    },
  }
}

export const systemProcesses: ProcessTable = makeSystemProcesses()

/**
 * Ends what a kept agent process leaves, unless it started before the last
 * boot or another process has its id now. The leader may have exited: its
 * background shells can still run (runner issue 06, the measure). `until`
 * is the latest start of a process of the agent, when the caller knows it:
 * the end of a turn or a stop in this run of the runner. It resolves with
 * true when it ended them.
 */
export async function endIfSame(
  processes: ProcessTable,
  kept: AgentProcess,
  options: { until?: number } = {},
): Promise<boolean> {
  // Nothing from before a boot runs, and each id is free again.
  const booted = await processes.bootedAt()
  if (booted === null || kept.startedAt < booted) return false
  const startedAt = await processes.startedAt(kept.group)
  if (startedAt !== null && !sameStart(startedAt, kept.startedAt)) return false
  // A leader that still runs can start a process until now.
  const until = startedAt === null ? (options.until ?? null) : Date.now()
  await processes.end(kept, until)
  return true
}
