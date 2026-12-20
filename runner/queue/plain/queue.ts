// The queue of one thread, in plain TypeScript. See ../types.ts.
import {
  decide,
  type Draft,
  type KeptCommand,
  type Receipt,
  sendHow,
} from "@jrnxf/agents/chat/protocol"

import {
  type Driver,
  type Entry,
  QUEUE_REFUSAL,
  type QueueCommand,
  type QueueEvent,
  type QueueState,
  type Step,
  type Taken,
  type ThreadQueue,
} from "../types"

/** A message that waits for its turn, with the command that sent it. */
type Waiting = { command: string; draft: Draft }

export function makeQueue(options: {
  driver: Driver
  /** The clock of the runner, in milliseconds. */
  now: () => number
}): ThreadQueue {
  const { driver, now } = options
  const kept = new Map<string, KeptCommand>()
  let seq = 0
  let turns = 0
  let turn: string | null = null
  let waiting: Waiting[] = []
  let last: Promise<unknown> = Promise.resolve()

  // One call at a time, in the order of the calls (rule 2). A call that
  // throws leaves the state as it was, and does not stop the calls after it.
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(async () => {
      const saved = { seq, turns, turn, waiting }
      try {
        return await work()
      } catch (error) {
        ;({ seq, turns, turn, waiting } = saved)
        throw error
      }
    })
    last = result.catch(() => undefined)
    return result
  }

  function state(): QueueState {
    return {
      turn,
      queued: waiting.map(({ command, draft }) => ({
        id: command,
        text: draft.text,
        draftId: draft.id,
        ...(draft.attachments ? { attachments: draft.attachments } : {}),
      })),
    }
  }

  function write(entries: Entry[], event: QueueEvent, inTurn?: string) {
    seq += 1
    entries.push({
      seq,
      at: now(),
      ...(inTurn === undefined ? {} : { turn: inTurn }),
      event,
    })
  }

  async function start(entries: Entry[], next: Waiting, queuedId?: string) {
    turns += 1
    const id = `turn-${turns}`
    await driver.start(id, next.draft)
    turn = id
    const { draft, command } = next
    write(
      entries,
      {
        type: "user.message",
        text: draft.text,
        draftId: draft.id,
        ...(queuedId === undefined ? {} : { queuedId }),
        ...(draft.attachments ? { attachments: draft.attachments } : {}),
        command,
      },
      id,
    )
  }

  async function startNext(entries: Entry[]) {
    const next = waiting[0]
    if (next === undefined) return
    await start(entries, next, next.command)
    waiting = waiting.slice(1)
  }

  async function cut(entries: Entry[], running: string) {
    await driver.stop(running)
    turn = null
    write(entries, { type: "run.cancel", from: "running", step: null }, running)
  }

  async function run(command: QueueCommand, entries: Entry[]) {
    switch (command.type) {
      case "message.send": {
        const message: Waiting = { command: command.id, draft: command.draft }
        const how = sendHow(command.how, turn !== null)
        if (turn === null) return start(entries, message)
        if (how === "auto") {
          waiting = [...waiting, message]
          return
        }
        if (how === "steer") {
          await driver.steer(turn, command.draft)
          write(
            entries,
            {
              type: "steer",
              id: command.draft.id,
              text: command.draft.text,
              ...(command.draft.attachments
                ? { attachments: command.draft.attachments }
                : {}),
              command: command.id,
            },
            turn,
          )
          return
        }
        await cut(entries, turn)
        return start(entries, message)
      }
      case "queue.remove": {
        if (!waiting.some((w) => w.command === command.queued)) {
          return {
            code: QUEUE_REFUSAL.queuedUnknown,
            message: "The message is no longer in the queue.",
          }
        }
        waiting = waiting.filter((w) => w.command !== command.queued)
        return
      }
      case "turn.cancel": {
        // decide() refused a cancel of any turn but the one that runs.
        await cut(entries, command.turn)
        return startNext(entries)
      }
    }
  }

  return {
    take: (command) =>
      serial(async (): Promise<Taken> => {
        const decided = decide(kept, { turn, approvals: new Map() }, command)
        if (decided !== null && decided.kind !== "new") {
          if (decided.kind === "refused") {
            kept.set(command.id, { command, receipt: decided.receipt })
          }
          return { receipt: decided.receipt, entries: [], state: state() }
        }
        const entries: Entry[] = []
        const refusal = await run(command, entries)
        const lastEntry = entries.at(-1)
        const receipt: Receipt = refusal
          ? { command: command.id, state: "refused", reason: refusal }
          : {
              command: command.id,
              state: "accepted",
              ...(lastEntry ? { seq: lastEntry.seq } : {}),
            }
        kept.set(command.id, { command, receipt })
        return { receipt, entries, state: state() }
      }),
    ended: (ended) =>
      serial(async (): Promise<Step> => {
        const entries: Entry[] = []
        if (ended === turn) {
          turn = null
          await startNext(entries)
        }
        return { entries, state: state() }
      }),
  }
}
