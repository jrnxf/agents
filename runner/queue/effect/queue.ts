// The queue of one thread, in Effect. See ../types.ts.
//
// The state lives in a SynchronizedRef: each call holds its lock while it
// runs, so the calls run one at a time, in order (rule 2). A call that fails
// leaves the state as it was.
import {
  decide,
  type Draft,
  type KeptCommand,
  type Receipt,
  type Refusal,
  sendHow,
} from "@jrnxf/agents/chat/protocol"
import { Clock, Data, Effect, SynchronizedRef } from "effect"

import {
  type Driver,
  type Entry,
  QUEUE_REFUSAL,
  type QueueCommand,
  type QueueEvent,
  type QueueState,
  type Step,
  type Taken,
} from "../types"

/** The driver refused a request. */
export class DriverError extends Data.TaggedError("DriverError")<{
  cause: unknown
}> {}

export type EffectQueue = {
  take(command: QueueCommand): Effect.Effect<Taken, DriverError>
  ended(turn: string): Effect.Effect<Step, DriverError>
}

/** A message that waits for its turn, with the command that sent it. */
type Waiting = { command: string; draft: Draft }

type State = {
  seq: number
  turns: number
  turn: string | null
  waiting: readonly Waiting[]
}

/** A call in progress: the state that it will commit and its entries. */
type Work = { state: State; entries: Entry[] }

const call = (request: () => Promise<void>) =>
  Effect.tryPromise({
    try: request,
    catch: (cause) => new DriverError({ cause }),
  })

const view = (state: State): QueueState => ({
  turn: state.turn,
  queued: state.waiting.map(({ command, draft }) => ({
    id: command,
    text: draft.text,
    draftId: draft.id,
    ...(draft.attachments ? { attachments: draft.attachments } : {}),
  })),
})

const write = (work: Work, event: QueueEvent, inTurn?: string) =>
  Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis
    const seq = work.state.seq + 1
    work.state = { ...work.state, seq }
    work.entries.push({
      seq,
      at,
      ...(inTurn === undefined ? {} : { turn: inTurn }),
      event,
    })
  })

export function makeQueue(driver: Driver): Effect.Effect<EffectQueue> {
  const start = (work: Work, next: Waiting, queuedId?: string) =>
    Effect.gen(function* () {
      const turns = work.state.turns + 1
      const id = `turn-${turns}`
      yield* call(() => driver.start(id, next.draft))
      work.state = { ...work.state, turns, turn: id }
      const { draft, command } = next
      yield* write(
        work,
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
    })

  const startNext = (work: Work) =>
    Effect.gen(function* () {
      const [next, ...rest] = work.state.waiting
      if (next === undefined) return
      yield* start(work, next, next.command)
      work.state = { ...work.state, waiting: rest }
    })

  const cut = (work: Work, running: string) =>
    Effect.gen(function* () {
      yield* call(() => driver.stop(running))
      work.state = { ...work.state, turn: null }
      yield* write(
        work,
        { type: "run.cancel", from: "running", step: null },
        running,
      )
    })

  const run = (
    work: Work,
    command: QueueCommand,
  ): Effect.Effect<Refusal | undefined, DriverError> =>
    Effect.gen(function* () {
      const { turn, waiting } = work.state
      switch (command.type) {
        case "message.send": {
          const message: Waiting = {
            command: command.id,
            draft: command.draft,
          }
          const how = sendHow(command.how, turn !== null)
          if (turn === null) {
            yield* start(work, message)
          } else if (how === "auto") {
            work.state = { ...work.state, waiting: [...waiting, message] }
          } else if (how === "steer") {
            yield* call(() => driver.steer(turn, command.draft))
            yield* write(
              work,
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
          } else {
            yield* cut(work, turn)
            yield* start(work, message)
          }
          return undefined
        }
        case "queue.remove": {
          if (!waiting.some((w) => w.command === command.queued)) {
            return {
              code: QUEUE_REFUSAL.queuedUnknown,
              message: "The message is no longer in the queue.",
            }
          }
          work.state = {
            ...work.state,
            waiting: waiting.filter((w) => w.command !== command.queued),
          }
          return undefined
        }
        case "turn.cancel": {
          // decide() refused a cancel of any turn but the one that runs.
          yield* cut(work, command.turn)
          yield* startNext(work)
          return undefined
        }
      }
    })

  return Effect.gen(function* () {
    // The receipts change only at the end of a call, when it can no
    // longer fail, so they live outside the ref.
    const kept = new Map<string, KeptCommand>()
    const ref = yield* SynchronizedRef.make<State>({
      seq: 0,
      turns: 0,
      turn: null,
      waiting: [],
    })

    const take = (command: QueueCommand) =>
      SynchronizedRef.modifyEffect(ref, (state) =>
        Effect.gen(function* () {
          const decided = decide(
            kept,
            { turn: state.turn, approvals: new Map() },
            command,
          )
          if (decided !== null && decided.kind !== "new") {
            if (decided.kind === "refused") {
              kept.set(command.id, { command, receipt: decided.receipt })
            }
            const taken: Taken = {
              receipt: decided.receipt,
              entries: [],
              state: view(state),
            }
            return [taken, state] as const
          }
          const work: Work = { state, entries: [] }
          const refusal = yield* run(work, command)
          const last = work.entries.at(-1)
          const receipt: Receipt = refusal
            ? { command: command.id, state: "refused", reason: refusal }
            : {
                command: command.id,
                state: "accepted",
                ...(last ? { seq: last.seq } : {}),
              }
          kept.set(command.id, { command, receipt })
          const taken: Taken = {
            receipt,
            entries: work.entries,
            state: view(work.state),
          }
          return [taken, work.state] as const
        }),
      )

    const ended = (turn: string) =>
      SynchronizedRef.modifyEffect(ref, (state) =>
        Effect.gen(function* () {
          const work: Work = { state, entries: [] }
          if (turn === state.turn) {
            work.state = { ...state, turn: null }
            yield* startNext(work)
          }
          const step: Step = { entries: work.entries, state: view(work.state) }
          return [step, work.state] as const
        }),
      )

    return { take, ended }
  })
}
