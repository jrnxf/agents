// The thread token stays out of each log line, event, stored row and error
// text (tools for threads spec, rule 3). Each driver puts the token in the
// MCP config of its agent, and an agent can echo its config, so each value
// that a driver gives the runner goes through one of these first.

import type { DeltaEvent } from "@jrnxf/agents/chat/protocol"

import type { DriverSink, ToolServerAccess } from "../queue/types"

const mark = "[redacted]"

/**
 * Removes the token of the thread from a text, and each other live token
 * that the registry knows. With no access, the text stays.
 */
export function tokenRedactor(
  access: ToolServerAccess | undefined,
): (text: string) => string {
  if (access === undefined || access.token === "") return (text) => text
  const { token, redact } = access
  return (text) => {
    const own = text.replaceAll(token, mark)
    return redact?.(own) ?? own
  }
}

// A character of a token (base64url).
const tokenChar = /[A-Za-z0-9_-]/

// The trailing run of token characters of a text, up to `max` of them.
function tailOf(text: string, max: number): string {
  let start = text.length
  while (start > text.length - max && tokenChar.test(text.charAt(start - 1))) {
    start -= 1
  }
  return text.slice(start)
}

/** The live text of one step that went out, and the tail that waits. */
type Stream = {
  delta: DeltaEvent
  held: string
  /** The characters that came from the driver. */
  taken: number
  /** The characters that went out, after the redact. */
  sent: number
}

function streamKey(delta: DeltaEvent): string {
  switch (delta.type) {
    case "text.delta":
    case "thinking.delta":
      return `${delta.type} ${delta.step}`
    case "tool.output":
    case "command.delta":
      return `${delta.type} ${delta.toolUseId}`
  }
}

/**
 * A sink that removes the tokens from each value before the runner gets
 * it. A token is base64url, so a replace inside JSON keeps the JSON valid.
 * With no access, it is the sink itself.
 *
 * A live delta is a part of a text, so a token can come in two deltas, and
 * neither one holds all of it. The sink holds back the trailing run of
 * token characters of each live text (up to one less than a token), and
 * puts it in front of the next delta of the same text. A stored event of
 * the step, an approval, a question and the end of the turn send each tail
 * that waits first, so no text is lost.
 */
export function redactedSink(
  sink: DriverSink,
  access: ToolServerAccess | undefined,
): DriverSink {
  if (access === undefined || access.token === "") return sink
  const redact = tokenRedactor(access)
  const hold = access.token.length - 1
  // The live texts of each turn, by stream key.
  const turns = new Map<string, Map<string, Stream>>()

  function clean<T>(value: T): T {
    const json = JSON.stringify(value)
    if (json === undefined) return value
    const safe = redact(json)
    return safe === json ? value : (JSON.parse(safe) as T)
  }

  function out(turn: string, stream: Stream, text: string) {
    const { delta } = stream
    const at = delta.type === "command.delta" ? { at: stream.sent } : {}
    stream.sent += text.length
    sink.live(turn, clean({ ...delta, ...at, text }))
  }

  function live(turn: string, delta: DeltaEvent) {
    let streams = turns.get(turn)
    if (streams === undefined) {
      streams = new Map()
      turns.set(turn, streams)
    }
    const key = streamKey(delta)
    const cut = delta.type === "tool.output" && delta.cut === true
    let stream = streams.get(key)
    if (stream === undefined || cut) {
      stream = { delta, held: "", taken: 0, sent: 0 }
      streams.set(key, stream)
    }
    // A command delta that does not follow the last one keeps its offset,
    // and the tail before it goes out alone.
    if (delta.type === "command.delta" && delta.at !== stream.taken) {
      if (stream.held !== "") out(turn, stream, stream.held)
      stream.held = ""
      stream.sent += delta.at - stream.taken
      stream.taken = delta.at
    }
    stream.taken += delta.text.length
    stream.delta = delta
    const text = redact(stream.held + delta.text)
    const tail = tailOf(text, hold)
    stream.held = tail
    const now = text.slice(0, text.length - tail.length)
    // A delta with no text to send yet sends nothing, unless it cuts.
    if (now !== "" || cut) out(turn, stream, now)
    // Only the first part of a cut replaces the output. The held tail of it
    // goes out later, and it must add to that part, not replace it.
    if (delta.type === "tool.output" && cut) {
      const { cut: _cut, ...rest } = delta
      stream.delta = rest
    }
  }

  // Sends each tail that waits, of one step or of the whole turn. A stream
  // stays until the turn ends, so a later delta of it keeps its offset.
  function flush(turn: string, step?: number) {
    for (const stream of turns.get(turn)?.values() ?? []) {
      if (step !== undefined && stream.delta.step !== step) continue
      if (stream.held !== "") out(turn, stream, stream.held)
      stream.held = ""
    }
  }

  return {
    event(turn, event) {
      if ("step" in event && typeof event.step === "number") {
        flush(turn, event.step)
      }
      sink.event(turn, clean(event))
    },
    live,
    ended(turn, outcome) {
      flush(turn)
      turns.delete(turn)
      sink.ended(turn, clean(outcome))
    },
    approval(turn, request) {
      flush(turn)
      return sink.approval(turn, clean(request))
    },
    question(turn, request) {
      flush(turn)
      return sink.question(turn, clean(request))
    },
    saved: (data) => sink.saved(clean(data)),
    begin: (turn, model) => sink.begin(turn, model),
    tasks: (list) => sink.tasks(clean(list)),
    process: (turn, pid) => sink.process(turn, pid),
    exited: (turn, pid, end) => sink.exited(turn, pid, end),
  }
}
