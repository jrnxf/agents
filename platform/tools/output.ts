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
