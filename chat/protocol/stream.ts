// The frames of the run stream (GET /api/runs/:id/events in agents, spec
// 5.4) on top of the stored events.
import type { StepStartEvent, ToolInputEvent } from "./events"
import type { Cursor, OpenState, SessionInfo } from "./session"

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
// - `session`: the state of the session (see ApiSession), before the replay
//   and again at each change. No `id:`.
// - `snapshot`: what is open after the replay, when a client connects in the
//   middle of a block or a tool call (see ApiSnapshot). No `id:`.
// - `live`: the replay is complete. No `id:`.
// - `reset`: the log no longer holds the seq of the client. The client starts
//   again from 0. No `id:`.
// - `text.delta` and `thinking.delta`: a delta, with no `id:`.
// - `tool.output`: the output of a running tool call, with no `id:` (see
//   ApiToolOutput).
// - `command.delta`: the next characters of the command of a Bash call, or
//   the whole path of a file call, while the model writes the input, with
//   no `id:` (see ApiCommandDelta).
// - `end`: the last frame. The run reached `succeeded`, `failed` or
//   `cancelled`, and the server closes the stream after it. A client that
//   sees `end` must not connect again.
export type ApiRunDelta = {
  type: "text.delta" | "thinking.delta"
  step: number
  text: string
  // True on a frame that the client made from a `snapshot` frame. Its text
  // is the whole text of the block so far, so the client replaces what it
  // has for this step and does not append. The service never sets it.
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
  // True on a frame that the client made from a `snapshot` frame. Its text
  // is the output so far (at most the last 30 000 characters), so the client
  // replaces what it has for this step. The service never sets it.
  snapshot?: true
  // True when the start of the output is gone. On a snapshot: the output
  // went over the cap. Without it, an output of exactly 30 000 characters
  // cannot be told from one that lost its start. On a delta: the service
  // skipped output to catch up, so the text replaces what the client has.
  cut?: true
}

// The command of a Bash call while the model writes it (spec live run
// stability, rule 1). The client appends each text to the command of the
// step when `at` equals the length of what it has, and drops it otherwise.
// The tool.input frame holds the whole command, so a client may drop these
// frames once it has the input. No snapshot holds them: a client that
// connects while the model writes waits for the input.
export type ApiCommandDelta = {
  type: "command.delta"
  step: number
  toolUseId: string
  // How many characters of the command came before this text.
  at: number
  text: string
}

export type ApiRunEnd = {
  type: "end"
  state: "succeeded" | "failed" | "cancelled"
}

// What is open when a client connects in the middle of it: the text of the
// open block so far, and the output so far of each running call (at most the
// last 30 000 characters). The client replaces what it has for those steps.
export type ApiSnapshot = { type: "snapshot"; open: OpenState }

// The replay is complete. Each frame after it is live.
export type ApiLive = { type: "live" }

// The state of the session, and what it can do now.
export type ApiSession = { type: "session" } & SessionInfo

// The history changed below the client. It clears and starts from 0.
export type ApiReset = { type: "reset" }

// The tail read (thread protocol spec 5.13). `gap` is the first frame of a
// stream with `tail=`, with no `id:`. `before` is the cursor of the entry
// before the first entry that the stream sends: the app gives it to the
// first history page (spec 5.14). `turns` is the count of turn starts before
// that entry. A stream that reaches `seq` 1 sends no `gap`.
export type ApiGap = { type: "gap"; before: Cursor; turns: number }
