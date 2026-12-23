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

// The fewest characters of a piece of the token that the sink marks at
// the edge of a text. A plain word matches a piece of 6 by chance about
// once in 10^9 checks, so a real word is almost never marked. After a
// mark, the sink drops the token characters that follow it up to the
// first character that the token does not hold, and drops the glue after
// that too when it holds a piece of 6. So after a mark, a client sees no
// more than 5 raw characters of the token in a row: 30 of the 256 bits of
// a token. A command gap or an output cut starts a new run, so each part
// between them can show 5 more on the wire. No driver sends a gap or a cut
// today.
const minPiece = 6

// The leading run of token characters of a text.
function leadOf(text: string): string {
  let end = 0
  while (end < text.length && tokenChar.test(text.charAt(end))) end += 1
  return text.slice(0, end)
}

// The text with its longest end that is a piece of the token marked: the
// start of a token that the end of a live text cut. `edge` is the run of
// token characters that went out just before the text: when the piece
// reaches into it, the whole text is marked, as the edge is already out.
function markEnd(edge: string, text: string, token: string): string {
  const all = edge + text
  for (let n = Math.min(all.length, token.length - 1); n >= minPiece; n--) {
    if (token.includes(all.slice(all.length - n))) {
      return text.slice(0, Math.max(0, text.length - n)) + mark
    }
  }
  return text
}

// The text with its longest start that is a piece of the token marked: the
// rest of a token whose start went out before a break of the live text.
// The piece can start inside `edge`, the run of token characters that
// went out just before.
function markStart(edge: string, text: string, token: string): string {
  let longest = 0
  for (let from = 0; from <= edge.length; from++) {
    const before = edge.slice(from)
    const most = Math.min(text.length, token.length - 1 - before.length)
    for (let n = most; n > longest; n--) {
      if (before.length + n < minPiece) break
      if (token.includes(before + text.slice(0, n))) {
        longest = n
        break
      }
    }
  }
  return longest === 0 ? text : mark + text.slice(longest)
}

/** The live text of one step that went out, and the tail that waits. */
type Stream = {
  delta: DeltaEvent
  held: string
  /**
   * True when the next text may start inside a token: a tail went out
   * before its end was known, an offset jumped, or a cut dropped a start.
   */
  broken: boolean
  /** The characters that came from the driver. */
  taken: number
  /** The characters that went out, after the redact. */
  sent: number
  /** The run of token characters at the end of what went out. */
  edge: string
  /**
   * True when what went out ends with a mark that the sink put there: the
   * token characters that follow it can be the rest of the token, so they
   * are dropped. A mark that the agent wrote itself does not count.
   */
  marking: boolean
  /**
   * True when what went out ends with a gap, such as a line break: the run
   * of token characters that follows it can be the rest of a token that
   * the gap split.
   */
  gap: boolean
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

// The value with `fix` run on each string and each key of it. A replace
// in the JSON text can match across an escape: a token that starts with
// n, after a line break, puts `\n` and the rest of the token there, and
// the replace would break the JSON.
function eachString<T>(json: string, fix: (text: string) => string): T {
  return JSON.parse(json, (_key, item: unknown) => {
    if (typeof item === "string") return fix(item)
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return item
    }
    return Object.fromEntries(
      Object.entries(item).map(([key, inner]) => [fix(key), inner]),
    )
  }) as T
}

/**
 * A sink that removes the tokens from each value before the runner gets
 * it. The redact runs on each string of a value, so the JSON stays valid.
 * With no access, it is the sink itself.
 *
 * A live delta is a part of a text, so a token can come in two deltas, and
 * neither one holds all of it. The sink holds back the trailing run of
 * token characters of each live text (up to one less than a token), and
 * puts it in front of the next delta of the same text. A stored event of
 * the step, an approval, a question and the end of the turn send each tail
 * that waits first, so no text is lost.
 *
 * A tail that goes out before the rest of its text comes can be the start
 * of a token whose rest never comes live: an ACP tool output that changed
 * goes out only in its result. So a tail that goes out alone has its
 * longest end that is a piece of the token marked, and the start of the
 * next text of that stream has its piece marked. The text stays, and only
 * the piece goes. A gap in a text, such as a line break, a tab or a space,
 * can split a token too, so a piece of the token next to a gap is marked,
 * in a live text as in a stored one. A plain word next to a gap matches a
 * piece by chance about once in 2 billion checks, so a real word is almost
 * never marked. A piece of the token of another thread stays: the registry
 * keeps only the hash of each token (`access.redact`), so the sink can find
 * only a whole one.
 */
export function redactedSink(
  sink: DriverSink,
  access: ToolServerAccess | undefined,
): DriverSink {
  if (access === undefined || access.token === "") return sink
  const redact = tokenRedactor(access)
  const { token } = access
  const hold = token.length - 1
  // The live texts of each turn, by stream key.
  const turns = new Map<string, Map<string, Stream>>()

  // A whole token in a string is in its JSON as it is, as JSON escapes no
  // token character. So a JSON with no match holds no token.
  function clean<T>(value: T): T {
    const json = JSON.stringify(value)
    if (json === undefined || redact(json) === json) return value
    return eachString(json, redact)
  }

  // Each run of minPiece characters of the token: a string with none of
  // them holds no piece that the sink marks.
  const pieces = Array.from({ length: token.length - minPiece + 1 }, (_, at) =>
    token.slice(at, at + minPiece),
  )

  // A cut line next to a run of token characters: an ellipsis, maybe with
  // space and a bracket between, as the cut of a size limit writes it, or
  // the " (cut)" that a Codex approval or question puts after a cut text.
  const cutAfter = /^\s*[[(]?\s*(?:…|\.\.\.|cut\))/
  const cutBefore = /(?:…|\.\.\.)\s*[\])]?\s*$/
  // A gap that can split a token in a text: a space, a line break, a tab or
  // another control or format character, the text escape of a hidden
  // character (`⟨U+202E⟩`), a terminal colour code (`\e[01;31m`), or a JSON
  // escape that a tool printed as text (`\n`, `\u00e9`). A colour code and
  // a JSON escape end with a token character, so the scan of a text takes
  // each gap whole before it takes a run of token characters. A colour code
  // with no final byte is a gap too, up to the end of the text or the first
  // character that is not a parameter byte, so its digits do not join a run.
  const gap = String.raw`\x1b\[[0-9;?]*[@-~]?|⟨U\+[0-9A-F]{4,6}⟩|\\(?:u[0-9A-Fa-f]{4}|[nrtfbu])|[\s\p{Cc}\p{Cf}]`
  const scan = new RegExp(`(${gap})|[A-Za-z0-9_-]+`, "gu")
  const gapAt = new RegExp(gap, "uy")
  const endsWithGap = new RegExp(`(?:${gap})$`, "u")
  // A JSON escape or a colour code that the end of a live text cuts: a lone
  // backslash, `\u` with fewer than 4 hex digits, or an escape character with
  // the start of its code. A code of more than 64 parameter bytes does not
  // wait, so a long one cannot hold the stream back.
  const cutEscape = new RegExp(
    String.raw`(?:\\(?:u[0-9A-Fa-f]{0,3})?|\x1b(?:\[[0-9;?]{0,64})?)$`,
    "u",
  )

  // The text with each piece of the token marked that touches a cut or a
  // gap in it, as the live path marks a piece at a break. `start` and `end`
  // are true when an edge of the text is a break too. `edge` is the run of
  // token characters that went out just before the text. A run of token
  // characters that other text touches on both sides, such as `id=<run>.`,
  // stays.
  function markRuns(text: string, edge: string, start: boolean, end: boolean) {
    if (!pieces.some((piece) => (edge + text).includes(piece))) return text
    // The end of the last gap of the scan.
    let gapTo = -1
    return text.replaceAll(
      scan,
      (found: string, isGap: string | undefined, at: number) => {
        const to = at + found.length
        if (isGap !== undefined) {
          gapTo = to
          return found
        }
        gapAt.lastIndex = to
        let marked = found
        if (
          (at === 0 && start) ||
          gapTo === at ||
          cutBefore.test(text.slice(Math.max(0, at - 10), at))
        ) {
          marked = markStart("", marked, token)
        }
        if (
          (to === text.length && end) ||
          gapAt.test(text) ||
          cutAfter.test(text.slice(to, to + 10))
        ) {
          marked = markEnd(at === 0 ? edge : "", marked, token)
        }
        return marked
      },
    )
  }

  // A stored event, an approval or a question with the tokens removed, and
  // each piece of the token at an edge or a cut of its strings marked. The
  // redact finds only a whole token, and a stored text can hold a piece: a
  // tool result that a size limit cut through the token, the end of an
  // output whose start went out live, or a title that a card cut.
  function cleanStored<T>(value: T): T {
    const json = JSON.stringify(value)
    if (json === undefined) return value
    if (!pieces.some((piece) => json.includes(piece))) return clean(value)
    return eachString(json, (text) => markRuns(redact(text), "", true, true))
  }

  // The escape at the end of a held tail that a delta break cut, or "".
  function cutEscapeOf(text: string): string {
    return cutEscape.exec(text.slice(-72))?.[0] ?? ""
  }

  // The start of an escape, up to the token characters of its end.
  const escapeStart = new RegExp(
    String.raw`(?:\\(?:u[0-9A-Fa-f]{0,3})?|\x1b\[[0-9;?]{0,64})$`,
    "u",
  )

  // The end of a live text that waits for the next delta: its run of token
  // characters, up to one less than a token. When the text ends with a cut
  // escape, the escape waits too, with the run of token characters before
  // it, so the next delta sees the escape whole as a gap.
  function heldOf(text: string): string {
    const escape = cutEscapeOf(text)
    if (escape === "") return tailOf(text, hold)
    const body = text.slice(0, text.length - escape.length)
    const from = body.length - tailOf(body, hold).length
    // A cut escape starts a gap or a character that the token does not
    // hold. So when the run before it is longer than the hold, the run goes
    // out now, marked as a run before a gap, and only the escape waits.
    if (from > 0 && tokenChar.test(body.charAt(from - 1))) {
      return escape
    }
    // The run before a cut escape can end a whole escape, such as the `n`
    // of `\n\`. That escape goes out whole, so it stays one gap.
    const inside = escapeStart.exec(body.slice(Math.max(0, from - 72), from))
    if (inside !== null) {
      gapAt.lastIndex = from - inside[0].length
      if (gapAt.test(body) && gapAt.lastIndex > from) {
        return body.slice(gapAt.lastIndex) + escape
      }
    }
    return body.slice(from) + escape
  }

  // The characters of the token itself.
  const alphabet = new Set(token)

  // A text that follows a mark of the sink, with the token characters at its
  // start that can be the rest of the token dropped. The rest of a token has
  // only characters of the token, so the drop ends at the first character
  // that the token does not hold, and the glue after it stays: the `s` of
  // `<token>s`. Glue that holds a piece of the token goes too.
  function afterMark(text: string): string {
    const lead = leadOf(text)
    let end = 0
    while (end < lead.length && alphabet.has(lead.charAt(end))) end += 1
    const glue = lead.slice(end)
    if (pieces.some((piece) => glue.includes(piece))) {
      return text.slice(lead.length)
    }
    return text.slice(end)
  }

  // A held tail that goes out before the rest of its text: what can be the
  // rest of the token dropped after a mark, or with its end that is a piece
  // of the token marked. A cut escape at its end goes out as it is.
  function tailAlone(stream: Stream): string {
    const escape = cutEscapeOf(stream.held)
    const run = stream.held.slice(0, stream.held.length - escape.length)
    if (stream.marking) return afterMark(run) + escape
    // After a break or a gap, the tail can start with the rest of a token
    // and end with other token characters glued to it.
    if (stream.broken || stream.gap) {
      const start = markStart(stream.edge, run, token)
      // A cut escape after the run is a gap too, so the rest of the run
      // after the mark has its end marked as well.
      if (start !== run && escape !== "") {
        return mark + markEnd("", start.slice(mark.length), token) + escape
      }
      if (start !== run) return start
    }
    return markEnd(stream.edge, run, token) + escape
  }

  // Sends a text of the stream. `marked` is true when the text ends with a
  // mark that the sink put there.
  function out(turn: string, stream: Stream, text: string, marked: boolean) {
    const { delta } = stream
    const at = delta.type === "command.delta" ? { at: stream.sent } : {}
    stream.sent += text.length
    stream.edge = tailOf(stream.edge + text, token.length - 1)
    if (text !== "") {
      stream.marking = marked
      stream.gap = endsWithGap.test(text.slice(-128))
    }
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
      // The text of a cut starts where the output was cut.
      stream = {
        delta,
        held: "",
        broken: cut,
        taken: 0,
        sent: 0,
        edge: "",
        marking: false,
        gap: false,
      }
      streams.set(key, stream)
    }
    // A command delta that does not follow the last one keeps its offset,
    // and the tail before it goes out alone.
    if (delta.type === "command.delta" && delta.at !== stream.taken) {
      const text = stream.held === "" ? "" : tailAlone(stream)
      // A held tail has token characters only, up to a cut escape, so a mark
      // at its end is the sink's.
      if (text !== "") out(turn, stream, text, text.endsWith(mark))
      stream.held = ""
      stream.broken = true
      stream.sent += delta.at - stream.taken
      stream.taken = delta.at
    }
    stream.taken += delta.text.length
    stream.delta = delta
    const raw = stream.held + delta.text
    let text = redact(raw)
    // After a break, the start of the text can be the rest of a token. A
    // text of token characters only, shorter than a token, waits
    // whole in the tail, so the check waits for more of it.
    if (stream.broken && tailOf(text, hold) !== text) {
      text = stream.marking
        ? afterMark(text)
        : markStart(stream.edge, text, token)
      stream.broken = false
    }
    const tail = heldOf(text)
    stream.held = tail
    // Each run of token characters that went out whole and touches a gap or
    // a cut is marked, so a token that a line break splits does not go out.
    // The held tail waits for its end.
    const now = markRuns(
      text.slice(0, text.length - tail.length),
      stream.edge,
      stream.gap,
      tail !== "" && !tokenChar.test(tail.charAt(0)),
    )
    // A delta with no text to send yet sends nothing, unless it cuts. A mark
    // at the end of what goes out is the sink's, unless the agent wrote it:
    // each step above changes only runs of token characters, so the mark
    // that the agent wrote stays just before the tail, as in the raw text.
    const marked = now.endsWith(mark) && !raw.endsWith(mark + tail)
    if (now !== "" || cut) out(turn, stream, now, marked)
    // A run longer than the tail can go out with a mark at its end, and its
    // end waits in the tail. The next text drops the token characters after
    // the mark that can be the rest of the token, as after a break.
    if (marked && tail !== "") stream.broken = true
    // No driver sends a cut today, but the protocol allows it.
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
      if (stream.held === "") continue
      const text = tailAlone(stream)
      // A held tail has token characters only, so a mark at its end is the
      // sink's.
      if (text !== "") out(turn, stream, text, text.endsWith(mark))
      stream.held = ""
      stream.broken = true
    }
  }

  return {
    event(turn, event) {
      if ("step" in event && typeof event.step === "number") {
        flush(turn, event.step)
      }
      sink.event(turn, cleanStored(event))
    },
    live,
    ended(turn, outcome) {
      flush(turn)
      turns.delete(turn)
      sink.ended(turn, clean(outcome))
    },
    approval(turn, request) {
      flush(turn)
      return sink.approval(turn, cleanStored(request))
    },
    question(turn, request) {
      flush(turn)
      return sink.question(turn, cleanStored(request))
    },
    saved: (data) => sink.saved(clean(data)),
    begin: (turn, model) => sink.begin(turn, model),
    tasks: (list) => sink.tasks(clean(list)),
    process: (turn, pid) => sink.process(turn, pid),
    exited: (turn, pid, end) => sink.exited(turn, pid, end),
    mode: (turn, mode) => sink.mode(turn, mode),
  }
}
