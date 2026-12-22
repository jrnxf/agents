// The characters that a file name of the owner must not hold. The UI and
// the prompt of the agent show the name as one line of text. A control
// character (`\p{Cc}`, NUL and a line break among them), a line or a
// paragraph separator (U+2028, U+2029) and a bidi control (U+202A to
// U+202E, U+2066 to U+2069) can make it look like a second line, or turn
// `txt.exe` into `exe.txt`. The upload of the host and the upload and the
// thread host of the runner refuse a name with one.
const BREAKING = /[\p{Cc}\p{Zl}\p{Zp}‪-‮⁦-⁩]/u

/** Whether a name holds a character that breaks its line of text. */
export function nameBreaksLine(name: string): boolean {
  return BREAKING.test(name)
}

/**
 * The text as a JSON string, with each separator and bidi control escaped
 * too. `JSON.stringify` leaves U+2028, U+2029 and the bidi controls as
 * they are.
 */
export function quotedLine(text: string): string {
  return JSON.stringify(text).replace(
    /[\p{Zl}\p{Zp}‪-‮⁦-⁩]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )
}
