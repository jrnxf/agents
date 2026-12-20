// The queue of one thread. See ./types.ts.
import {
  decide,
  type Draft,
  type KeptCommand,
  type Receipt,
  REFUSAL,
  type Refusal,
  sendHow,
} from "@jrnxf/agents/chat/protocol"

import type {
  Append,
  Driver,
  Entry,
  QueueCommand,
  QueueEvent,
  QueueState,
  Step,
  Taken,
  ThreadQueue,
} from "./types"

/** A message that waits for its turn, with the command that sent it. */
type Waiting = { command: string; draft: Draft }

/** A driver request rejected. The effects before it stay. */
class DriverFailed extends Error {
  constructor(readonly reason: unknown) {
    super("A driver request rejected.", { cause: reason })
  }
}

// Each state change comes right after the driver request that it follows, so
// a request that rejects halfway leaves the state that the driver made.
async function request(call: () => Promise<void>) {
  try {
    await call()
  } catch (error) {
    throw new DriverFailed(error)
  }
}

export function makeQueue(options: {
  driver: Driver
  append: Append
  /** Makes the id of a new turn. A random UUID by default. */
  newTurn?: () => string
}): ThreadQueue {
  const { append, newTurn = () => crypto.randomUUID() } = options
  const kept = new Map<string, KeptCommand>()
  let turn: string | null = null
  let waiting: Waiting[] = []
  let last: Promise<unknown> = Promise.resolve()

  // One call at a time, in the order of the calls (rule 2). A call that
  // throws does not stop the calls after it.
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work)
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

  function write(entries: Entry[], inTurn: string, event: QueueEvent) {
    entries.push(append(inTurn, event))
  }

  async function start(entries: Entry[], next: Waiting, queuedId?: string) {
    const id = newTurn()
    await request(() => options.driver.start(id, next.draft))
    turn = id
    const { draft, command } = next
    write(entries, id, {
      type: "user.message",
      text: draft.text,
      draftId: draft.id,
      ...(queuedId === undefined ? {} : { queuedId }),
      ...(draft.attachments ? { attachments: draft.attachments } : {}),
      command,
    })
  }

  async function startNext(entries: Entry[]) {
    const next = waiting[0]
    if (next === undefined) return
    await start(entries, next, next.command)
    waiting = waiting.slice(1)
  }

  async function cut(entries: Entry[], running: string) {
    await request(() => options.driver.stop(running))
    turn = null
    write(entries, running, { type: "run.cancel", from: "running", step: null })
  }

  async function run(
    command: QueueCommand,
    entries: Entry[],
  ): Promise<Refusal | undefined> {
    switch (command.type) {
      case "message.send": {
        const message: Waiting = { command: command.id, draft: command.draft }
        const how = sendHow(command.how, turn !== null)
        if (turn === null) {
          if (waiting.length === 0) {
            await start(entries, message)
            return
          }
          // A queued message failed to start before. It goes first, and
          // this message joins the queue only when it started.
          await startNext(entries)
          waiting = [...waiting, message]
          return
        }
        if (how === "auto") {
          waiting = [...waiting, message]
          return
        }
        if (how === "steer") {
          const running = turn
          await request(() => options.driver.steer(running, command.draft))
          write(entries, running, {
            type: "steer",
            id: command.draft.id,
            text: command.draft.text,
            ...(command.draft.attachments
              ? { attachments: command.draft.attachments }
              : {}),
            command: command.id,
          })
          return
        }
        await cut(entries, turn)
        await start(entries, message)
        return
      }
      case "queue.remove": {
        if (!waiting.some((w) => w.command === command.queued)) {
          return {
            code: REFUSAL.queuedUnknown,
            message: "The message is no longer in the queue.",
          }
        }
        waiting = waiting.filter((w) => w.command !== command.queued)
        return
      }
      case "turn.cancel": {
        // decide() refused a cancel of any turn but the one that runs.
        await cut(entries, command.turn)
        await startNext(entries)
        return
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
        let refusal: Refusal | undefined
        let failed: { error: unknown } | undefined
        try {
          refusal = await run(command, entries)
        } catch (thrown) {
          if (!(thrown instanceof DriverFailed)) throw thrown
          failed = { error: thrown.reason }
          refusal = {
            code: REFUSAL.commandFailed,
            message: "The agent failed to take the command.",
          }
        }
        const lastEntry = entries.at(-1)
        const receipt: Receipt = refusal
          ? { command: command.id, state: "refused", reason: refusal }
          : {
              command: command.id,
              state: "accepted",
              ...(lastEntry ? { seq: lastEntry.seq } : {}),
            }
        kept.set(command.id, { command, receipt })
        return { receipt, entries, state: state(), ...failed }
      }),
    ended: (ended) =>
      serial(async (): Promise<Step> => {
        const entries: Entry[] = []
        if (ended !== turn) return { entries, state: state() }
        turn = null
        try {
          await startNext(entries)
        } catch (thrown) {
          if (!(thrown instanceof DriverFailed)) throw thrown
          return { entries, state: state(), error: thrown.reason }
        }
        return { entries, state: state() }
      }),
  }
}
