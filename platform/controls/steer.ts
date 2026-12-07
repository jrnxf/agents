// Steer a run by id (spec 5.14). A running run gets the message as a steer:
// the runner stores it at once and marks it read when the model has it. The
// live test tests/live/steer.live.ts shows when that is. A queued steer can
// be taken back until the read. A waiting run has no process, so the message
// becomes a note for the coming answer of the owner (T26 reads the notes).

import { randomUUID, type UUID } from "node:crypto"

import { toRef, type AttachmentRecord } from "../db/attachments"
import {
  getRun,
  readPendingNotes,
  RunNotInStateError,
  type RunRecord,
} from "../db/runs"
import { readHeldSteer, readSteerIds } from "../db/steers"
import { isTerminalState } from "../runs/lifecycle"
import { RunNotLiveError } from "../runtime/runner"

import type { Attachments } from "../attachments/service"
import type { Db } from "../db/pool"
import type { Executor } from "../runs/executor"
import type { NoteEvent } from "../runtime/events"

export type SteerFailure =
  | "bad_request"
  | "not_found"
  | "not_live"
  | "read"
  | "removed"
  | "dropped"
  | "in_flight"
  | "files_gone"

export class SteerError extends Error {
  readonly reason: SteerFailure

  constructor(reason: SteerFailure, message: string) {
    super(message)
    this.name = "SteerError"
    this.reason = reason
  }
}

export type SteerResult = {
  id: string
  /** A steer for the running query, or a note for a waiting run. */
  kind: "steer" | "note"
}

export type Steerer = {
  /**
   * Gives the run the message. Throws SteerError: bad_request for a blank
   * or long text, not_found for an unknown run, not_live for a run that
   * takes no message (queued, ended, or left in `running` with no process).
   * A steer that names uploads claims them first (interactive session spec
   * 5.5), and gives them back when no message sends them. The claim throws
   * AttachmentError.
   */
  steer(
    runId: string,
    text: string,
    attachments?: readonly string[],
  ): Promise<SteerResult>
  /**
   * Takes a steer back before the model reads it. A repeat after a remove
   * succeeds. Throws SteerError: not_live when the run has no process here,
   * not_found for an unknown steer, read after the read, and dropped for a
   * steer that the end of the stream left undelivered.
   */
  remove(runId: string, steerId: string): Promise<void>
  /**
   * Stops the turn in flight, and the queued steers run next (interactive
   * session spec 5.3). A held steer goes to the queue again with no
   * interrupt. Throws SteerError: not_found for an unknown run or steer,
   * not_live for a run that takes no message, read, removed or dropped for
   * a steer that is no longer queued, in_flight while another Send now
   * waits for its interrupt result, and files_gone for a held steer with
   * images only whose files left the store.
   */
  sendNow(runId: string, steerId: string): Promise<void>
  /** The notes for the coming answer of a waiting run, in order. */
  pendingNotes(runId: string): Promise<(NoteEvent & { seq: number })[]>
}

// The same cap as the input of a manual start.
export const maxSteerLength = 10_000

// A run that moves between the read and the write (it defers, or the owner
// answers) shows as a changed state. Each round reads the row again. A run
// changes state only a few times, so the rounds are few.
const maxRounds = 5

export function createSteerer(deps: {
  db: Db
  executor: Executor
  /** The uploads of the owner. With none, a steer takes no attachment. */
  attachments?: Pick<
    Attachments,
    | "claim"
    | "release"
    | "forSteer"
    | "removeSteerFiles"
    | "forgetSteerFiles"
    | "images"
  >
}): Steerer {
  const { db, executor } = deps

  // A steer that the model read or that became a note keeps its files in
  // the sandbox. The executor deletes the files of a steer that drops (spec
  // 5.5), so this keeps its names for that.
  const service = deps.attachments
  if (service !== undefined) {
    executor.subscribeAll((notice) => {
      if (notice.type !== "event") return
      const { event } = notice
      if (event.type === "steer.read" || event.type === "note") {
        service.forgetSteerFiles(event.id)
      }
    })
  }

  // The id of the steer comes first, so its rows name it.
  async function claim(
    run: RunRecord,
    ids: readonly string[],
  ): Promise<{ id: UUID; records: AttachmentRecord[] } | null> {
    if (ids.length === 0) return null
    if (deps.attachments === undefined) {
      throw new SteerError("bad_request", "This service takes no attachments.")
    }
    const id = randomUUID()
    const records = await deps.attachments.claim(ids, { run, steerId: id })
    return { id, records }
  }

  // A steer that no message sent gives its uploads back, and the files that
  // it wrote leave the sandbox, so the agent cannot read them (spec 5.5).
  async function release(
    runId: string,
    claimed: { id: string } | null,
  ): Promise<void> {
    if (claimed === null) return
    await deps.attachments?.release(runId, [claimed.id])
    await deps.attachments?.removeSteerFiles(runId, claimed.id)
  }

  function notLive(run: RunRecord): SteerError {
    if (run.state === "queued") {
      return new SteerError("not_live", "The run has not started yet.")
    }
    if (isTerminalState(run.state)) {
      return new SteerError(
        "not_live",
        `The run already ended as ${run.state}.`,
      )
    }
    return new SteerError("not_live", "The run takes no more messages.")
  }

  async function readRun(runId: string): Promise<RunRecord> {
    const run = await getRun(db, runId)
    if (run === null) {
      throw new SteerError("not_found", `No run with id "${runId}".`)
    }
    return run
  }

  return {
    async steer(runId, rawText, attachments = []) {
      const text = rawText.trim()
      if (text === "" && attachments.length === 0) {
        throw new SteerError("bad_request", "The message is empty.")
      }
      if (text.length > maxSteerLength) {
        throw new SteerError(
          "bad_request",
          `The message is longer than ${maxSteerLength} characters.`,
        )
      }
      for (let round = 0; round < maxRounds; round++) {
        const run = await readRun(runId)
        if (run.state === "waiting") {
          const claimed = await claim(run, attachments)
          try {
            const note = await executor.addNote(
              runId,
              text,
              claimed === null
                ? undefined
                : { id: claimed.id, attachments: claimed.records.map(toRef) },
            )
            return { id: note.id, kind: "note" }
          } catch (error) {
            await release(runId, claimed)
            if (error instanceof RunNotInStateError) continue
            throw error
          }
        }
        if (run.state !== "running") throw notLive(run)
        const claimed = await claim(run, attachments)
        try {
          const accepted = await executor.steer(
            runId,
            text,
            claimed === null || service === undefined
              ? undefined
              : () => service.forSteer(run, claimed.id, claimed.records),
          )
          if (accepted === null) throw notLive(run)
          return { id: accepted.id, kind: "steer" }
        } catch (error) {
          await release(runId, claimed)
          // The stream gave its last result. The run ends or defers soon,
          // and a message for it now has no turn to go to.
          if (error instanceof RunNotLiveError) throw notLive(run)
          throw error
        }
      }
      throw new Error(`The run ${runId} did not settle for a steer.`)
    },

    async remove(runId, steerId) {
      const removal = await executor.removeSteer(runId, steerId)
      if (removal === null) throw notLive(await readRun(runId))
      switch (removal) {
        case "removed":
          // Its uploads are unsent again, and its files are gone (spec 5.5).
          // A steer that Send now pushed again keeps them: the session
          // holds its first message.
          if (!(await readSteerIds(db, runId, [steerId])).has(steerId)) {
            await release(runId, { id: steerId })
          }
          return
        case "read":
          throw new SteerError("read", "The model has read the message.")
        case "dropped":
          throw new SteerError(
            "dropped",
            "The run gave its last answer before the model read the message.",
          )
        case "not_found":
          throw new SteerError("not_found", `No steer with id "${steerId}".`)
      }
    },

    async sendNow(runId, steerId) {
      let answer = await executor.sendNow(runId, steerId)
      // A held steer of an earlier stream: a defer or a restart started the
      // stream again, and the session holds the cut turn.
      if (answer === "not_found") {
        const held = await readHeldSteer(db, runId, steerId)
        if (held !== null) {
          // A steer with images only has no text and no lines, and the
          // model API refuses an empty message, so it sends its images
          // again (spec 5.5).
          const imageIds = held.refs
            .filter((ref) => ref.kind === "image")
            .map((ref) => ref.id)
          const imagesOnly = held.text === "" && held.lines.length === 0
          const images =
            imagesOnly && service !== undefined
              ? await service.images(imageIds)
              : []
          // With its files gone, the push would be an empty message, and
          // the model API would fail the turn. So nothing goes, and the
          // steer stays held.
          if (imagesOnly && images.length === 0) {
            throw new SteerError(
              "files_gone",
              "The images of this message are gone, so it cannot go again.",
            )
          }
          answer = await executor.sendNow(runId, steerId, {
            text: held.text,
            lines: held.lines,
            images,
          })
        }
      }
      if (answer === null) throw notLive(await readRun(runId))
      switch (answer) {
        case "sending":
          return
        case "read":
          throw new SteerError("read", "The model has read the message.")
        case "removed":
          throw new SteerError("removed", "The owner took the message back.")
        case "dropped":
          throw new SteerError(
            "dropped",
            "The run gave its last answer before the model read the message.",
          )
        case "in_flight":
          throw new SteerError(
            "in_flight",
            "Another Send now waits for the turn in flight to stop.",
          )
        case "not_live":
          throw new SteerError("not_live", "The run takes no more messages.")
        case "not_found":
          throw new SteerError("not_found", `No steer with id "${steerId}".`)
      }
    },

    pendingNotes: (runId) => readPendingNotes(db, runId),
  }
}
