// The characters that a file name of the owner must not hold. The UI and
// the prompt of the agent show the name as one line of text. A control
// character (`\p{Cc}`, NUL and a line break among them), a line or a
// paragraph separator (U+2028, U+2029) and a bidi control (`Bidi_Control`:
// U+061C, U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069) can make
// it look like a second line, or turn `txt.exe` into `exe.txt`. The upload
// of the host and the upload and the thread host of the runner refuse a
// name with one.
const BREAKING = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u

/** Whether a name holds a character that breaks its line of text. */
export function nameBreaksLine(name: string): boolean {
  return BREAKING.test(name)
}

/**
 * Whether a name holds a path separator: `/`, or `\`, which Windows reads
 * as one. The host and the runner refuse such a name, so a file can go
 * from one to the other with its name.
 */
export function nameHasSeparator(name: string): boolean {
  return name.includes("/") || name.includes("\\")
}

/**
 * A combining mark after three others in a row. A stack of marks draws over
 * the text above and below it. Pointed Hebrew, Hindi and vowelled Arabic
 * use up to three marks on one letter, so the fourth one is the first that
 * this matches.
 */
export const MARK_STACK = /(?<=[\p{Mn}\p{Me}]{3})[\p{Mn}\p{Me}]/u

// A character that shows nothing: a format character (`\p{Cf}`: the
// zero-width characters, the soft hyphen, the tag characters U+E0000 to
// U+E007F and the bidi controls), a Default_Ignorable_Code_Point (the
// variation selectors, the Hangul fillers and the unassigned code points
// that a font draws as nothing), the braille blank (U+2800), which draws
// as a space that no trim removes, or a lone surrogate (`\p{Cs}`), which a
// font draws as nothing or as a box.
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\p{Cs}]/u

const UNPLAIN = new RegExp(
  `${BREAKING.source}|${INVISIBLE.source}|${MARK_STACK.source}|\\\\`,
  "gu",
)

/**
 * The name with `_` for each character that breaks its line of text, each
 * character that shows nothing, each mark of a stack after the third, and
 * each `\`, which the host and the runner refuse in a name. A Linux file
 * name may hold a `\`.
 * For a name that the agent picks: the owner sees all of it, as it is. A
 * name of the owner keeps its characters.
 */
export function plainName(name: string): string {
  return name.replace(UNPLAIN, "_")
}

/**
 * The text as a JSON string, with each separator and bidi control escaped
 * too. `JSON.stringify` leaves U+2028, U+2029 and the bidi controls as
 * they are.
 */
export function quotedLine(text: string): string {
  return JSON.stringify(text).replace(
    /[\p{Zl}\p{Zp}\p{Bidi_Control}]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )
}
