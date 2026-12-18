// The room for a run with a workspace (M4 6.9, criterion 46). Its sandbox
// takes the memory of its run profile (run profile spec 3.4) from the total of all sandboxes, from the
// start of a stream to its end. A new run also needs free disk. A run with no
// room is held: it keeps its state and has a reason. A new run is held too when
// the read of the free disk gets no answer in its time. A recheck claims each
// held run in turn, so the runs of one recheck share one read of the free
// disk. With a hung Podman, the recheck then waits for one time limit, not one
// for each run.
//
// The runs that wait for memory go on in their order. No later run with a
// workspace passes the first of them, so small runs do not starve a big one.
// A run that needs more than the total waits for nothing that can happen. It
// fails at once, and it blocks no other run.

import { remember } from "../remember"
import { SandboxError, type Sandbox } from "../sandbox"
import {
  limitRecord,
  type CauseFacts,
  type FailureCause,
} from "./failure-cause"

/**
 * The memory that the sandbox of a run needs, and where it comes from: the
 * approved run profile of a repository, or the platform default.
 */
export type RoomNeed = {
  memoryMb: number
  /** The repository of the run profile, or null for the platform default. */
  profileOf: string | null
}

const GIB = 1024 ** 3

/**
 * `disk` frees up outside the service, so the caller checks again later.
 * `fail` is for a run that can never fit: the caller fails it with the
 * message.
 */
export type AdmissionAnswer =
  | "go"
  | "memory"
  | "disk"
  | { fail: string; facts: CauseFacts }

export type Admission = {
  /** Takes the room for one stream of a run, or says what it waits for. */
  admit(
    runId: string,
    /** Undefined for a run with no sandbox. */
    need: RoomNeed | undefined,
    /** True for the first stream of a run, which makes a new volume. */
    options: { newStart: boolean },
  ): Promise<AdmissionAnswer>
  /** Gives back the memory of a run, or its place in the wait for memory. */
  release(runId: string): void
  /** Why a run is held, or undefined. */
  reason(runId: string): string | undefined
  /** The typed cause of the hold of a run, or undefined. */
  hold(runId: string): FailureCause | undefined
  /** The runs whose sandbox holds memory now, each with its MB. */
  reserved(): { runId: string; memoryMb: number }[]
}

export type AdmissionDeps = {
  /** With none, no run is held: a run with a workspace fails at its start. */
  sandbox?: Sandbox
  /** `config.sandbox.memoryTotalMb`. */
  memoryTotalMb: number
  /** `config.sandbox.minFreeDiskGb`. */
  minFreeDiskGb: number
  /**
   * How long one read of the free disk serves each new run, a failed read
   * too. Shorter than the wait before a recheck, so a recheck reads again.
   */
  freeDiskKeepMs: number
  /**
   * Memory became free, or another run is now first in the wait for it: a
   * held run can have room.
   */
  onRoom: () => void
  /**
   * The free disk held a new run. The sweeper then removes kept volumes
   * before their keep time (interactive session 5.2).
   */
  onDiskHold?: () => void
  log: (message: string) => void
}

// The cause of a hold or a fail for the room of the sandbox.
function roomCause(
  status: "refused" | null,
  limits: ReturnType<typeof limitRecord>[],
): FailureCause {
  return {
    layer: "sandbox",
    status,
    errorType: null,
    upstreamRequestId: null,
    requestId: null,
    limits,
  }
}

export function createAdmission(deps: AdmissionDeps): Admission {
  const { sandbox, memoryTotalMb, minFreeDiskGb, onRoom, log } = deps
  const freeDisk =
    sandbox &&
    remember(() => sandbox.freeDiskBytes(), deps.freeDiskKeepMs, {
      failMs: deps.freeDiskKeepMs,
    })
  // The memory of each run that has a stream, in MB.
  const reserved = new Map<string, number>()
  // The runs that wait for memory, in the order of their first try.
  const waiting = new Set<string>()
  const reasons = new Map<string, { text: string; cause: FailureCause }>()

  function hold(runId: string, reason: string, cause: FailureCause): void {
    reasons.set(runId, { text: reason, cause })
  }

  /** Why the disk holds a new run, or null. */
  async function diskHold(
    read: (key: string) => Promise<number>,
  ): Promise<{ text: string; cause: FailureCause } | null> {
    if (minFreeDiskGb === 0) return null
    // Free disk with no answer is not known.
    const freeDiskCause = (freeGb: number | null) =>
      roomCause(null, [
        limitRecord("free_disk", {
          held: true,
          used: freeGb,
          max: minFreeDiskGb,
          unit: "gb",
        }),
      ])
    try {
      const free = await read("free disk")
      if (free >= minFreeDiskGb * GIB) return null
      deps.onDiskHold?.()
      const gb = (free / GIB).toFixed(1)
      return {
        text: `Waits for free disk. The container storage has ${gb} GB free, and a new workspace needs ${minFreeDiskGb} GB free (SANDBOX_MIN_FREE_DISK_GB).`,
        cause: freeDiskCause(Number(gb)),
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      const line = text.split("\n")[0]
      log(`The free disk could not be read: ${line}`)
      // With no answer, the disk can be full, and the start can hang too.
      if (error instanceof SandboxError && error.code === "no_answer") {
        return {
          text: `Waits for free disk. The free disk of the container storage could not be read: ${line}`,
          cause: freeDiskCause(null),
        }
      }
      // A host with no working Podman: the run starts, and its start fails
      // with the real error. A hold would hide it.
      return null
    }
  }

  return {
    async admit(runId, room, { newStart }) {
      if (room === undefined || freeDisk === undefined) return "go"
      const need = room.memoryMb
      if (newStart) {
        const reason = await diskHold(freeDisk)
        if (reason !== null) {
          hold(runId, reason.text, reason.cause)
          // A resume needs no free disk, so it must not stay behind this run.
          if (waiting.delete(runId)) onRoom()
          return "disk"
        }
      }
      const total = `the total for all sandboxes (SANDBOX_MEMORY_TOTAL_MB) is ${memoryTotalMb} MB`
      let used = 0
      for (const mb of reserved.values()) used += mb
      const memory = (held: boolean) =>
        limitRecord("sandbox_memory", {
          held,
          used,
          max: memoryTotalMb,
          unit: "mb",
          need,
        })
      if (need > memoryTotalMb) {
        reasons.delete(runId)
        if (waiting.delete(runId)) onRoom()
        const cause = roomCause("refused", [memory(true)])
        return {
          fail: `The run cannot start: its sandbox needs ${need} MB of memory (${room.profileOf === null ? "the platform default" : `limits.memoryMb in the run profile of ${room.profileOf}`}), and ${total}. Raise SANDBOX_MEMORY_TOTAL_MB to at least ${need} MB.`,
          facts: cause,
        }
      }
      const [first] = waiting
      const behind = first !== undefined && first !== runId
      if (behind || used + need > memoryTotalMb) {
        waiting.add(runId)
        hold(
          runId,
          `Waits for sandbox memory. It needs ${need} MB, and ${total}.`,
          roomCause(null, [memory(true)]),
        )
        return "memory"
      }
      reasons.delete(runId)
      reserved.set(runId, need)
      // The next run in the wait can fit beside this one.
      if (waiting.delete(runId)) onRoom()
      return "go"
    },

    release(runId) {
      reasons.delete(runId)
      const held = reserved.delete(runId)
      if (waiting.delete(runId) || held) onRoom()
    },

    reason: (runId) => reasons.get(runId)?.text,
    hold: (runId) => reasons.get(runId)?.cause,

    reserved: () =>
      [...reserved].map(([runId, memoryMb]) => ({ runId, memoryMb })),
  }
}
