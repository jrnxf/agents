// The logic of the editor of one key in the Store tab. The service applies the
// same limits (platform/db/store-checks.ts): a key has 1 to 200 characters,
// and a value is at most 64 KiB of compact JSON.
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser"

import { storeValueBytes } from "@platform/db/store-checks"
import type { Json } from "@platform/runtime/events"
import { kvLimits } from "@platform/tools/kv-limits"

import { sizeWords } from "./agent-view"

/** A JSON value, as the store holds it. */
export type StoreJson = Json

const count = (n: number) => n.toLocaleString("en-US")
const limitWords = `The limit is ${sizeWords(kvLimits.valueBytes)}.`

/** The size of a value as the service counts it: compact JSON, UTF-8 bytes. */
export function valueBytes(value: StoreJson): number {
  return storeValueBytes(value)
}

/**
 * The most items that the list view shows when a key opens. At 390 x 844,
 * the phone size of the tests, a field holds 24 characters per line. The
 * feed URLs of a digest have about 42 characters, so an item has two lines
 * and takes 60 px. The rest of the editor takes 138 px, and the first row of
 * the store ends 216 px down. So the whole editor of a list of 8 such items,
 * with its Save button, fits on the screen with no scroll (see
 * e2e/store-edit.spec.ts). A longer list opens as raw JSON, and the switch
 * shows it as a list on request.
 */
export const listItemsMax = 8

export function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

export function opensAsList(value: unknown): boolean {
  return isStringList(value) && value.length <= listItemsMax
}

export type EditorView = "list" | "raw"

export function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "null"
}

/** The value of the items of the list view. An empty item is not saved. */
export function listValue(items: readonly string[]): string[] {
  return items.filter((item) => item !== "")
}

export type ParsedDraft =
  | { ok: true; value: StoreJson }
  | {
      ok: false
      line: number
      column: number
      offset: number
      cause: string
    }

const causes: Record<string, string> = {
  CommaExpected: "a comma is missing before this item",
  ColonExpected: "a colon is missing after the field name",
  PropertyNameExpected: "a field name in double quotes is missing",
  ValueExpected: "a value is missing",
  CloseBracketExpected: "a ] is missing at the end of the list",
  CloseBraceExpected: "a } is missing at the end of the object",
  EndOfFileExpected: "the text goes on after the value",
  UnexpectedEndOfString: "a string has no closing quote",
  InvalidCommentToken: "JSON has no comments",
  UnexpectedEndOfComment: "JSON has no comments",
  InvalidNumberFormat: "this number is not valid",
  UnexpectedEndOfNumber: "this number is not valid",
  InvalidUnicode: "this escape is not valid",
  InvalidEscapeCharacter: "this escape is not valid",
  InvalidSymbol: "this is not a JSON value",
}

function position(text: string, offset: number) {
  const before = text.slice(0, offset).split("\n")
  return {
    line: before.length,
    column: (before[before.length - 1]?.length ?? 0) + 1,
  }
}

/**
 * Parses the text of the raw view. JSON.parse decides if the text is valid.
 * Its messages differ in each browser, so a second parser finds the place and
 * the cause of an error.
 */
export function parseDraft(text: string): ParsedDraft {
  try {
    return { ok: true, value: JSON.parse(text) as StoreJson }
  } catch {
    const errors: ParseError[] = []
    parse(text, errors, { disallowComments: true, allowTrailingComma: false })
    // A comment is an error of the scanner. The parser reports it as a
    // missing value after it, so a comment at the start of a line counts
    // when no error comes before it.
    const first = errors[0]
    const lineComment = /^\s*\/[/*]/m.exec(text)
    const comment =
      lineComment !== null &&
      (first === undefined ||
        lineComment.index + lineComment[0].indexOf("/") <= first.offset)
        ? lineComment
        : null
    const offset = comment
      ? comment.index + comment[0].indexOf("/")
      : (first?.offset ?? 0)
    // A word with no quotes, where a field name goes, is a symbol to the
    // scanner and a missing name to the parser. The second says more.
    const second = errors[1]
    const code = comment
      ? "InvalidCommentToken"
      : first === undefined
        ? ""
        : printParseErrorCode(first.error) === "InvalidSymbol" &&
            second !== undefined &&
            printParseErrorCode(second.error) === "PropertyNameExpected"
          ? "PropertyNameExpected"
          : printParseErrorCode(first.error)
    return {
      ok: false,
      ...position(text, offset),
      offset,
      cause: causes[code] ?? "this character is not valid here",
    }
  }
}

export type Meta = { text: string; error: boolean }

/** The words of a value over the size limit, or null when it fits. */
export function sizeIssue(value: StoreJson): string | null {
  const bytes = valueBytes(value)
  if (bytes <= kvLimits.valueBytes) return null
  return (
    `The value is ${count(bytes)} bytes. ` +
    `The limit is ${count(kvLimits.valueBytes)} bytes. ` +
    `Remove ${count(bytes - kvLimits.valueBytes)} bytes.`
  )
}

function plural(n: number, one: string, many: string): string {
  return `${count(n)} ${n === 1 ? one : many}`
}

function kindWords(value: StoreJson): string {
  if (Array.isArray(value)) {
    return isStringList(value) && value.length > 0
      ? `A list of ${plural(value.length, "string", "strings")}`
      : `A list of ${plural(value.length, "item", "items")}`
  }
  if (value === null) return "Null"
  switch (typeof value) {
    case "string":
      return "A string"
    case "number":
      return "A number"
    case "boolean":
      return "A boolean"
    default:
      return `An object with ${plural(Object.keys(value).length, "field", "fields")}`
  }
}

/** The line under the list view. */
export function listMeta(items: readonly string[]): Meta {
  const value = listValue(items)
  const tooLarge = sizeIssue(value)
  if (tooLarge !== null) return { text: tooLarge, error: true }
  return {
    text: `${plural(value.length, "item", "items")}, ${sizeWords(valueBytes(value))}. ${limitWords}`,
    error: false,
  }
}

/** The line under the raw view. */
export function rawMeta(parsed: ParsedDraft): Meta {
  if (!parsed.ok) {
    return {
      text: `Not valid JSON. Line ${parsed.line}, column ${parsed.column}: ${parsed.cause}.`,
      error: true,
    }
  }
  const tooLarge = sizeIssue(parsed.value)
  if (tooLarge !== null) return { text: tooLarge, error: true }
  return {
    text: `Valid JSON. ${kindWords(parsed.value)}, ${sizeWords(valueBytes(parsed.value))}. ${limitWords}`,
    error: false,
  }
}

// A scheme with its slashes, as in "ftp://". A colon alone, as in "id:42",
// is a plain word.
const scheme = /^[a-z][a-z0-9+.-]*:\/\//i
// A host name with a dot and then a path, as in "bun.com/rss.xml", or a name
// that starts with "www.". A file name such as "notes.txt" is a plain word.
const bareHost = /^(?:www\.|[a-z0-9-]+(?:\.[a-z0-9-]+)+\/)/i

export function isWebUrl(text: string): boolean {
  if (!/^https?:\/\//i.test(text)) return false
  try {
    const url = new URL(text)
    return url.hostname !== ""
  } catch {
    return false
  }
}

/**
 * The URL check of one item of the list view. An item that looks like a URL
 * must be an http or https URL. In a list where another item is a URL, every
 * item must be one.
 */
export function itemIssue(
  item: string,
  items: readonly string[]
): string | null {
  if (item === "" || isWebUrl(item)) return null
  const looksLikeUrl = scheme.test(item) || bareHost.test(item)
  const inUrlList = items.some((other) => other !== item && isWebUrl(other))
  return looksLikeUrl || inUrlList
    ? "This item is not a URL. Start it with https:// or http://."
    : null
}

/** The check of the name of a new key. */
export function keyIssue(
  key: string,
  existing: readonly string[]
): string | null {
  if (key === "") return "Give the key a name."
  if (key.length > kvLimits.keyChars) {
    return `The key is longer than ${kvLimits.keyChars} characters.`
  }
  if (existing.includes(key)) {
    return "The store has this key. Open its row to change it."
  }
  return null
}
