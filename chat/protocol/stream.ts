// The frames of the run stream (GET /api/runs/:id/events in agents, spec
// 5.4) on top of the stored events.
import type { StepStartEvent, ToolInputEvent } from "./events"

// The states of a run. A run ends in `succeeded`, `failed` or `cancelled`.
export type RunState =
  | "queued"
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled"

// How the UI shows the result and the live output of a tool (M4 8, D18).
// The UI picks the block from this field, never from the name of the tool.
export type ApiOutputFormat = "text" | "terminal" | "diff"

// GET /api/runs/:id/events. The frames are named by `type` and have these
// data shapes:
// - a stored event (`run.start`, `step.start`, `step.end`, `tool.input`, ...):
//   the event with its `seq`, and `id:` is the seq.
//   A `step.start` of a tool step also has `output` (see ApiStepStart), and
//   a `tool.input` can have `limitSec` (see ApiToolInput). The event log
//   stores neither.
//   Each stored event also has `loggedAt` (see ApiLogged).
// - `clock`: the first frame of each connection, with the time of the
//   service (see ApiClock). No `id:`.
// - `text.delta` and `thinking.delta`: a delta, with no `id:`.
// - `tool.output`: the output of a running tool call, with no `id:` (see
//   ApiToolOutput).
// - `end`: the last frame. The run reached `succeeded`, `failed` or
//   `cancelled`, and the server closes the stream after it. A client that
//   sees `end` must not connect again.
export type ApiRunDelta = {
  type: "text.delta" | "thinking.delta"
  step: number
  text: string
  // True on the one frame that follows the replay when the client connects
  // in the middle of a block. Its text is the whole text of the block so far,
  // so the client replaces what it has for this step and does not append.
  snapshot?: true
}

// When the log took a stored event, in milliseconds on the clock of the
// service. A replay and a live frame of one event give the same time, so a
// duration between two events is the same on every load.
export type ApiLogged = { loggedAt: number }

// The first frame of each connection: the time of the service when it sent
// the frame. The UI takes one offset from it, to count the clock of a step
// that runs now on the clock of the browser, which does not have to match.
export type ApiClock = { type: "clock"; now: number }

// The step.start frame. A tool step has the format of its tool, from the
// current definition, so the UI can open the right block before the result.
export type ApiStepStart = StepStartEvent & {
  seq: number
  output?: ApiOutputFormat
}

// The tool.input frame. A call with a time limit has it in seconds, from the
// current definition of its tool, for the time bar of the live view (M4 8,
// E2). The event log does not store it.
export type ApiToolInput = ToolInputEvent & {
  seq: number
  limitSec?: number
}

// Output that a tool sends while its call runs (M4 6.4). The frames of one
// step are in order, and the client appends each text to the output of the
// step. The result of the call holds the final output, so a client may drop
// these frames once the step ends.
export type ApiToolOutput = {
  type: "tool.output"
  step: number
  toolUseId: string
  text: string
  // True on the one frame that follows the replay when the client connects
  // during the call. Its text is the output so far (at most the last 30 000
  // characters), so the client replaces what it has for this step.
  snapshot?: true
  // True when the start of the output is gone. On a snapshot: the output
  // went over the cap. Without it, an output of exactly 30 000 characters
  // cannot be told from one that lost its start. On a delta: the service
  // skipped output to catch up, so the text replaces what the client has.
  cut?: true
}

export type ApiRunEnd = {
  type: "end"
  state: "succeeded" | "failed" | "cancelled"
}
