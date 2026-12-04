// The text of a command or a file before a tool stores it (M4 6.3). Each
// tool removes terminal control codes, and `shell.run` cuts a long output to
// a size that reaches the model (D14).

import type { CommandOutput, LogBytes } from "../sandbox/types"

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
 * The text that the live view of a call gets when the end of the log in a
 * status starts after the part that the view has.
 */
export const skippedLine =
  "[The live view skipped part of the output. The log of the call has all of it.]\n"

const LF = 0x0a
const CR = 0x0d

export type LiveOutput = {
  /** The status of the running command. */
  update(status: CommandOutput): void
  /** The status of the ended command. Sends the rest, a part line too. */
  end(status: CommandOutput): void
}

/**
 * Turns the output of a running command into its new part, clean, in whole
 * lines (M4 6.4). The follower counts the bytes of the log that it has, so it
 * goes on at the exact byte, also above the cap of the status, where a status
 * gives only the end of the log. It holds back a line that is not complete:
 * an escape code can be split between two looks, and cleanText would leave
 * half of it.
 */
export function liveOutput(emit: (text: string) => void): LiveOutput {
  const decoder = new TextDecoder()
  // The follower sent or skipped the log up to this byte.
  let done = 0

  function send(raw: Uint8Array): void {
    const text = cleanText(decoder.decode(raw))
    if (text !== "") emit(text)
  }

  // For a status whose bytes start after `done`. A view with nothing yet gets
  // the output as it is, as its cut line tells of the cut.
  function sendPast(output: string, wholeLines: boolean): void {
    if (done > 0) return emit(skippedLine)
    const bytes = new TextEncoder().encode(output)
    send(wholeLines ? bytes.subarray(0, lineEnd(bytes)) : bytes)
  }

  return {
    update(status) {
      const { from, bytes } = logBytes(status)
      const end = lineEnd(bytes)
      if (done < from) {
        // A view with nothing yet waits for a line break, or for the end,
        // so the start of a long line is not lost.
        if (done === 0 && end === 0) return
        sendPast(status.output, true)
        done = from + (end || bytes.length)
      } else if (from + end > done) {
        send(bytes.subarray(done - from, end))
        done = from + end
      }
    },
    end(status) {
      const { from, bytes } = logBytes(status)
      if (done < from) sendPast(status.output, false)
      else send(bytes.subarray(done - from))
      done = from + bytes.length
    },
  }
}

// A status with no bytes of its own has the whole log as its output.
function logBytes({ output, log }: CommandOutput): LogBytes {
  return log ?? { from: 0, bytes: new TextEncoder().encode(output) }
}

// The end of the last whole line of the bytes, or 0 with none. A carriage
// return at the very end can be the first half of CR LF, so it waits for the
// next look. No byte of a longer UTF-8 character is a line break, so a cut
// here splits no character.
function lineEnd(bytes: Uint8Array): number {
  const body = bytes.at(-1) === CR ? bytes.subarray(0, -1) : bytes
  return Math.max(body.lastIndexOf(LF), body.lastIndexOf(CR)) + 1
}
