// The queue of one thread (runner issue 01). It takes the commands of a thread one at a time, in the
// order in which they came (thread protocol rule 2), and gives back a receipt
// for each one, with the entries and the state that the command made.
//
// The queue does no I/O. It talks to the agent only through the driver.
import type {
  Command,
  Draft,
  QueuedDraft,
  Receipt,
  RunCancelEvent,
  SteerEvent,
  UserMessageEvent,
} from "@jrnxf/agents/chat/protocol"

/** The commands that the queue does. The runner routes the others. */
export type QueueCommand = Extract<
  Command,
  { type: "message.send" | "queue.remove" | "turn.cancel" }
>

/**
 * The part that runs a turn of the agent. Each call resolves when the
 * driver took the request, not when the turn ends: the runner calls
 * `ended` of the queue when the turn ends.
 *
 * A request does not reject: a turn that fails to start or to run comes
 * back through `ended`. When a request rejects all the same, the call of the
 * queue rejects and leaves the state as it was before the call.
 */
export type Driver = {
  /** Start a turn with a message. */
  start(turn: string, message: Draft): Promise<void>
  /** Send a message into the turn that runs. */
  steer(turn: string, message: Draft): Promise<void>
  /** Stop a turn. */
  stop(turn: string): Promise<void>
}

/** The events that the queue writes. The driver writes the rest of a turn. */
export type QueueEvent =
  | (UserMessageEvent & { command: string })
  | (SteerEvent & { command: string })
  | RunCancelEvent

/** An entry of the log (thread protocol spec 5.1). */
export type Entry = {
  seq: number
  /** The time in milliseconds on the clock of the runner. */
  at: number
  turn?: string
  event: QueueEvent
}

/** The part of the state of a thread that the queue owns. */
export type QueueState = {
  /** The turn that runs now, or null. */
  turn: string | null
  queued: QueuedDraft[]
}

/** What a call to the queue did. */
export type Step = { entries: Entry[]; state: QueueState }

export type Taken = Step & { receipt: Receipt }

export type ThreadQueue = {
  /** Do one command. A command with a known id gets its first receipt. */
  take(command: QueueCommand): Promise<Taken>
  /**
   * The driver says that a turn ended. The next queued message starts the
   * next turn. The end of a turn that the queue cut already does nothing.
   * An accepted `turn.cancel` also starts the next queued message: a cancel
   * stops the turn only (runner spec, "A cancel and the queue").
   */
  ended(turn: string): Promise<Step>
}

/**
 * The refusals of the queue that the protocol does not list yet. They move
 * to `REFUSAL` of the protocol when the runner lands.
 */
export const QUEUE_REFUSAL = {
  /** The queued message has started a turn, or was removed. */
  queuedUnknown: "queued_unknown",
} as const
