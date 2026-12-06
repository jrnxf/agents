// Cancel a run by id (spec 5.8). A live run: the runner interrupts the query
// and the executor ends the run as cancelled, with the partial text kept in
// the transcript. A queued run leaves the queue. A waiting run has no
// process, so only its state changes. Both get the end marker.

import { getRun, type RunRecord } from "../db/runs"
import { InvalidRunMoveError, isTerminalState } from "../runs/lifecycle"

import type { Db } from "../db/pool"
import type { Executor } from "../runs/executor"

export class CancelError extends Error {
  readonly reason: "not_found" | "already_ended"

  constructor(reason: "not_found" | "already_ended", message: string) {
    super(message)
    this.name = "CancelError"
    this.reason = reason
  }
}

export type Canceller = {
  /**
   * Cancels the run and resolves with its final record. Two calls at once
   * for one run share one cancel and get the same record. Throws CancelError
   * for an unknown run and for a run that ended in another way.
   */
  cancel(runId: string): Promise<RunRecord>
}

// A state change that races a cancel (the run ends, or a slot takes the run)
// shows as a changed row. Each round reads the row again. The rounds are few
// because a run changes state only a few times.
const maxRounds = 5

export function createCanceller(deps: {
  db: Db
  executor: Executor
}): Canceller {
  const { db, executor } = deps
  const inFlight = new Map<string, Promise<RunRecord>>()

  async function cancelOnce(runId: string): Promise<RunRecord> {
    let interrupted = false
    for (let round = 0; round < maxRounds; round++) {
      const run = await getRun(db, runId)
      if (run === null) {
        throw new CancelError("not_found", `No run with id "${runId}".`)
      }
      if (isTerminalState(run.state)) {
        // After our own interrupt, `cancelled` is the answer we waited for.
        if (interrupted && run.state === "cancelled") return run
        throw new CancelError(
          "already_ended",
          `The run already ended as ${run.state}.`,
        )
      }
      try {
        if (run.state === "waiting") {
          return await executor.settleCancelled(runId, "waiting")
        }
        if (run.state === "queued" && executor.dequeue(runId)) {
          return await executor.settleCancelled(runId, "queued")
        }
        // Running, or queued with its slot just taken: stop the process.
        interrupted = (await executor.interrupt(runId)) || interrupted
        if (!interrupted) {
          // No process here, as for a run that a crash left in `running`.
          return await executor.settleCancelled(
            runId,
            run.state === "running" ? "running" : "queued",
          )
        }
      } catch (error) {
        // The run moved while we acted. Read it again.
        if (!(error instanceof InvalidRunMoveError)) throw error
      }
    }
    throw new Error(`The run ${runId} did not settle after a cancel.`)
  }

  return {
    cancel(runId) {
      const running = inFlight.get(runId)
      if (running !== undefined) return running
      const result = cancelOnce(runId).finally(() => inFlight.delete(runId))
      inFlight.set(runId, result)
      return result
    },
  }
}
