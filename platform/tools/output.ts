// The text of a command or a file before a tool stores it (M4 6.3). Each
// tool removes terminal control codes, and `shell.run` cuts a long output to
// a size that reaches the model (D14).

/**
 * The most characters of an output that the model gets: the first 10 000
 * and the last 20 000. C6 saw a result of 126 000 characters reach the model
 * as no output at all. The built-in Bash tool cuts at 30 000 (F14). No data
 * supports the split.
 */
export const outputLimits = {
  maxChars: 30_000,
  headChars: 10_000,
  tailChars: 20_000,
} as const

// The C0 control codes, DEL and the C1 control codes, but not tab and line
// feed.
// eslint-disable-next-line no-control-regex
const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g

/**
 * The text without the escape sequences of a terminal (colour, cursor,
 * title, link) and without other control codes. A carriage return becomes a
 * line feed, so each step of a progress bar stays readable on its own line.
 */
export function cleanText(text: string): string {
  return Bun.stripANSI(text).replace(/\r\n?/g, "\n").replace(controls, "")
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

/**
 * The output for the model. Above the limit, its start and its end, with a
 * line between them that names the log file with the full output. A cut
 * never splits a character.
 */
export function cutOutput(text: string, logPath: string): string {
  if (text.length <= outputLimits.maxChars) return text
  let headEnd = outputLimits.headChars
  if (isHighSurrogate(text.charCodeAt(headEnd - 1))) headEnd -= 1
  let tailStart = text.length - outputLimits.tailChars
  if (isLowSurrogate(text.charCodeAt(tailStart))) tailStart += 1
  return `${text.slice(0, headEnd)}\n[The middle of the output is cut here. The full output is in ${logPath}]\n${text.slice(tailStart)}`
}

/**
 * The text that the live view of a call gets when its log passed the cap of
 * the status between two looks, so the follower lost its place.
 */
export const skippedLine =
  "[The live view skipped part of the output. The log of the call has all of it.]\n"

// The end of the sent output that the follower looks for in a status that
// is not a longer copy of the last. 4 KB is a small part of the end of the
// log that a status gives (256 KB), and is long enough to be unique in most
// logs. No data supports the size.
const keyChars = 4096

export type LiveOutput = {
  /** The output so far of a running command, as its status gives it. */
  update(output: string): void
  /** The output of the ended command. Sends the rest, a part line too. */
  end(output: string): void
}

/**
 * Turns the output of a running command into its new part, clean, in whole
 * lines (M4 6.4). Each status gives the output from the start, so the
 * follower sends what is past the part it sent. It holds back a line that is
 * not complete: an escape code can be split between two looks, and cleanText
 * would leave half of it. Above the cap of the status, the status gives the
 * start of the log, a cut line and its end. The follower then finds the end
 * of the part it sent in the new output and goes on after it.
 */
export function liveOutput(emit: (text: string) => void): LiveOutput {
  // The output up to the last line break that was sent, as the last status
  // gave it.
  let seen = ""

  // Where the new part starts in `output`, or null when it is lost.
  function newStart(output: string): number | null {
    if (output.startsWith(seen)) return seen.length
    const key = seen.slice(-keyChars)
    const at = output.lastIndexOf(key)
    return at === -1 ? null : at + key.length
  }

  function send(raw: string): void {
    const text = cleanText(raw)
    if (text !== "") emit(text)
  }

  return {
    update(output) {
      const start = newStart(output)
      if (start === null) {
        emit(skippedLine)
        seen = output.slice(0, lineEnd(output, 0))
        return
      }
      const end = lineEnd(output, start)
      if (end === start) return
      send(output.slice(start, end))
      seen = output.slice(0, end)
    },
    end(output) {
      const start = newStart(output)
      if (start === null) emit(skippedLine)
      else send(output.slice(start))
      seen = output
    },
  }
}

// The end of the last whole line after `from`. A carriage return at the very
// end can be the first half of CR LF, so it waits for the next look.
function lineEnd(output: string, from: number): number {
  const body = output.endsWith("\r") ? output.slice(0, -1) : output
  const end = Math.max(body.lastIndexOf("\n"), body.lastIndexOf("\r")) + 1
  return Math.max(end, from)
}
