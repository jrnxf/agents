// The log of one protocol thread in the browser: its entries in seq order,
// and a run view for each turn. The runner tags each entry of a turn with
// the id of the turn (`turnId` on the wire), and the entries of two turns
// can interleave: a stopped turn writes its `result` after the
// `user.message` of the next turn. So the log keeps one run view per turn,
// and routes each delta to the turn of its step. The steps of a thread
// never repeat a number (the driver saves `nextStep`), so a step names one
// turn. The reducer is pure (no React, no DOM), so `bun test` covers it.
// `useThreadLog` at the end is the React hook that feeds it from a source.
import * as React from "react"

import {
  type ApiCommandDelta,
  type ApiRunDelta,
  type ApiToolOutput,
  type Cursor,
  type SessionEvent,
  type SessionFrame,
  type SessionInfo,
  type SessionSource,
} from "../protocol"
import {
  initialRunView,
  isRunEvent,
  reduceRunView,
  type Connection,
  type RunStreamFrame,
  type RunView,
  type StoredFrame,
} from "./run-stream"
import { follow } from "./session-stream"

/** One stored entry of the log of a thread. */
export type ThreadEntry = {
  seq: number
  /** When the log took it, on the clock of the runner. */
  at: number | null
  /** The turn of the entry. Null for an entry between two turns. */
  turn: string | null
  event: SessionEvent
}

export type ThreadLog = {
  /** The cursor of the last entry. A new subscription starts from it. */
  cursor: Cursor | null
  /** The entries, in seq order, each once. */
  entries: readonly ThreadEntry[]
  /** The run events of each turn, with their deltas, by turn id. */
  turns: ReadonlyMap<string, RunView>
  /** The turn of each step, from its `step.start`. */
  stepTurn: ReadonlyMap<number, string>
  /**
   * The state of the thread from its last `session` frame. The runner adds
   * the owner, the copy mark and the mailbox, which stay on the object.
   * Null until the first one.
   */
  state: SessionInfo | null
  /** True once the replay is complete. */
  live: boolean
  /** The clock of the runner less the clock of the browser. */
  clockOffsetMs: number
}

export function initialThreadLog(): ThreadLog {
  return {
    cursor: null,
    entries: [],
    turns: new Map(),
    stepTurn: new Map(),
    state: null,
    live: false,
    clockOffsetMs: 0,
  }
}

export type ThreadLogAction = {
  type: "frame"
  frame: SessionFrame
  /** The browser clock when the frame came. */
  at?: number
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/** The seq of an entry frame: its own field, else the seq of its cursor. */
function seqOf(event: Record<string, unknown>, cursor: Cursor): number | null {
  const own = num(event.seq)
  if (own !== null) return own
  const cut = cursor.lastIndexOf(":")
  const seq = Number(cursor.slice(cut + 1))
  return Number.isInteger(seq) && seq > 0 ? seq : null
}

function onTurn(
  log: ThreadLog,
  turn: string,
  frame: RunStreamFrame,
): ThreadLog {
  const current = log.turns.get(turn) ?? {
    ...initialRunView(),
    clockOffsetMs: log.clockOffsetMs,
  }
  const view = reduceRunView(current, frame)
  if (view === current && log.turns.has(turn)) return log
  const turns = new Map(log.turns)
  turns.set(turn, view)
  return { ...log, turns }
}

function onStep(
  log: ThreadLog,
  step: number,
  frame: RunStreamFrame,
): ThreadLog {
  const turn = log.stepTurn.get(step)
  return turn === undefined ? log : onTurn(log, turn, frame)
}

function deltaFrame(
  frame: Extract<SessionFrame, { type: "delta" }>,
  at: number | undefined,
): RunStreamFrame {
  const data: ApiRunDelta | ApiToolOutput | ApiCommandDelta =
    frame.kind === "tool"
      ? {
          type: "tool.output",
          step: frame.step,
          toolUseId: frame.toolUseId,
          text: frame.text,
          ...(frame.cut ? { cut: true as const } : {}),
        }
      : frame.kind === "command"
        ? {
            type: "command.delta",
            step: frame.step,
            toolUseId: frame.toolUseId,
            at: frame.at,
            text: frame.text,
          }
        : {
            type: frame.kind === "text" ? "text.delta" : "thinking.delta",
            step: frame.step,
            text: frame.text,
          }
  return { event: data.type, data, at }
}

function onEvent(
  log: ThreadLog,
  frame: Extract<SessionFrame, { type: "event" }>,
): ThreadLog {
  const raw = frame.event as SessionEvent & Record<string, unknown>
  const seq = seqOf(raw, frame.cursor)
  const last = log.entries.at(-1)
  // A replay from a cursor gives each entry once. A repeat changes nothing.
  if (seq === null || (last !== undefined && seq <= last.seq)) {
    return { ...log, cursor: frame.cursor }
  }
  const turn = text(raw.turnId) ?? text(raw.turn)
  const at = num(raw.loggedAt) ?? num(raw.at)
  const entry: ThreadEntry = { seq, at, turn, event: raw }
  let next: ThreadLog = {
    ...log,
    cursor: frame.cursor,
    entries: [...log.entries, entry],
  }
  if (turn === null || !isRunEvent(raw)) return next
  if (raw.type === "step.start") {
    const step = num(raw.step)
    if (step !== null) {
      const stepTurn = new Map(next.stepTurn)
      stepTurn.set(step, turn)
      next = { ...next, stepTurn }
    }
  }
  const data = { ...raw, seq, loggedAt: at ?? undefined } as StoredFrame
  return onTurn(next, turn, { event: raw.type, id: seq, data })
}

export function reduceThreadLog(
  log: ThreadLog,
  action: ThreadLogAction,
): ThreadLog {
  const { frame, at } = action
  switch (frame.type) {
    case "event":
      return onEvent(log, frame)
    case "delta":
      return onStep(log, frame.step, deltaFrame(frame, at))
    case "snapshot": {
      let next = log
      const { block, toolOutputs } = frame.open
      if (block !== null) {
        const data: ApiRunDelta = {
          type: block.kind === "text" ? "text.delta" : "thinking.delta",
          step: block.step,
          text: block.text,
          snapshot: true,
        }
        next = onStep(next, block.step, { event: data.type, data })
      }
      for (const output of toolOutputs) {
        const data: ApiToolOutput = {
          type: "tool.output",
          step: output.step,
          toolUseId: output.toolUseId,
          text: output.text,
          snapshot: true,
          ...(output.cut ? { cut: true as const } : {}),
        }
        next = onStep(next, output.step, { event: data.type, data })
      }
      return next
    }
    case "session": {
      const { type: _, ...state } = frame
      return { ...log, state }
    }
    case "live":
      return log.live ? log : { ...log, live: true }
    case "clock": {
      if (at === undefined) return log
      const clockOffsetMs = frame.now - at
      const clock: RunStreamFrame = {
        event: "clock",
        data: { type: "clock", now: frame.now },
        at,
      }
      const turns = new Map(
        [...log.turns].map(([id, view]) => [id, reduceRunView(view, clock)]),
      )
      return { ...log, clockOffsetMs, turns }
    }
    case "reset":
      return initialThreadLog()
    // The runner writes no end frame: a thread takes new turns for its
    // whole life.
    case "end":
      return log
  }
}

/**
 * The log of one thread, followed from its source: it subscribes, and
 * subscribes again from its last cursor when the frames end. The caller
 * keys the component by the thread, and passes one source per thread.
 */
export function useThreadLog(source: SessionSource): {
  log: ThreadLog
  connection: Connection
} {
  const [log, dispatch] = React.useReducer(
    reduceThreadLog,
    undefined,
    initialThreadLog,
  )
  const [connection, setConnection] = React.useState<Connection>("connecting")
  React.useEffect(() => {
    const controller = new AbortController()
    void follow(source, controller.signal, {
      frame: (frame) => dispatch({ type: "frame", frame, at: Date.now() }),
      connection: setConnection,
    })
    return () => controller.abort()
  }, [source])
  return { log, connection }
}
