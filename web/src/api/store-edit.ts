import { storeValueBytes } from "@platform/db/store-checks"
import { kvLimits } from "@platform/tools/kv-limits"
// The logic of the editor of one key in the Store tab. The service applies the
// same limits (platform/db/store-checks.ts): a key has 1 to 200 characters,
// and a value is at most 64 KiB of compact JSON.
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser"

import { sizeWords } from "./agent-view"

import type { Json } from "@jrnxf/agents/chat/protocol"

/** A JSON value, as the store holds it. */
export type StoreJson = Json

const count = (n: number) => n.toLocaleString("en-US")
const limitWords = `The limit is ${sizeWords(kvLimits.valueBytes)}.`

/** The size of a value as the service counts it: compact JSON, UTF-8 bytes. */
export function valueBytes(value: StoreJson): number {
  return storeValueBytes(value)
}

export function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

/** The six types of a JSON value. The editor asks for one before the value. */
export type ValueType =
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "array"
  | "object"

export const valueTypes: readonly { type: ValueType; name: string }[] = [
  { type: "string", name: "String" },
  { type: "number", name: "Number" },
  { type: "boolean", name: "Boolean" },
  { type: "null", name: "Null" },
  { type: "array", name: "Array" },
  { type: "object", name: "Object" },
]

export function typeOf(value: StoreJson): ValueType {
  if (Array.isArray(value)) return "array"
  if (value === null) return "null"
  switch (typeof value) {
    case "string":
      return "string"
    case "number":
      return "number"
    case "boolean":
      return "boolean"
    default:
      return "object"
  }
}

/**
 * The rows of the Array and Object inputs hold strings. An array or an
 * object with another type of value opens as JSON.
 */
export function holdsRows(value: StoreJson): boolean {
  if (Array.isArray(value)) return isStringList(value)
  if (value === null || typeof value !== "object") return false
  return Object.values(value).every((item) => typeof item === "string")
}

export function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "null"
}

/** The value of the items of the Array input. An empty item is not saved. */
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
    column: (before.at(-1)?.length ?? 0) + 1,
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

/** The size line shows from this part of the limit. */
export const nearShare = 0.8

/**
 * The size line under the value: an error over the limit, the size near
 * the limit, and null for a value far under it.
 */
export function sizeLine(value: StoreJson): Meta | null {
  const tooLarge = sizeIssue(value)
  if (tooLarge !== null) return { text: tooLarge, error: true }
  const bytes = valueBytes(value)
  if (bytes < nearShare * kvLimits.valueBytes) return null
  const lead = Array.isArray(value)
    ? plural(value.length, "item", "items")
    : typeof value === "string"
      ? plural([...value].length, "character", "characters")
      : plural(Object.keys(value ?? {}).length, "field", "fields")
  return { text: `${lead}, ${sizeWords(bytes)}. ${limitWords}`, error: false }
}

/** The draft of the editor, with the input of each type. */
export type DraftInput = {
  type: ValueType | null
  str: string
  num: string
  bool: boolean
  items: readonly string[]
  fields: readonly { name: string; value: string }[]
  /** An array or an object in the JSON input, not in rows. */
  json: boolean
  text: string
}

export type DraftValue =
  | { ok: true; value: StoreJson }
  | { ok: false; issue: string }

const numberText = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/

function okValue(value: StoreJson): DraftValue {
  return { ok: true, value }
}

/** The value of a draft, or the reason it has none. */
export function draftValue(draft: DraftInput): DraftValue {
  switch (draft.type) {
    case null:
      return { ok: false, issue: "Pick a type for the value." }
    case "string":
      return okValue(draft.str)
    case "boolean":
      return okValue(draft.bool)
    case "null":
      return okValue(null)
    case "number": {
      const text = draft.num.trim()
      if (text === "") return { ok: false, issue: "Enter a number." }
      const value = Number(text)
      return numberText.test(text) && Number.isFinite(value)
        ? okValue(value)
        : {
            ok: false,
            issue:
              "Not a number. Use digits, with an optional minus sign and decimal point.",
          }
    }
  }
  if (draft.json) {
    const parsed = parseDraft(draft.text)
    if (!parsed.ok) {
      return {
        ok: false,
        issue: `Not valid JSON. Line ${parsed.line}, column ${parsed.column}: ${parsed.cause}.`,
      }
    }
    return typeOf(parsed.value) === draft.type
      ? parsed
      : {
          ok: false,
          issue: `This JSON is not ${draft.type === "array" ? "an array" : "an object"}.`,
        }
  }
  if (draft.type === "array") return okValue(listValue(draft.items))
  const used = draft.fields.filter((f) => f.name !== "" || f.value !== "")
  if (used.some((f) => f.name === "")) {
    return { ok: false, issue: "Give each field a name." }
  }
  const names = used.map((f) => f.name)
  const twice = names.find((name, index) => names.indexOf(name) !== index)
  if (twice !== undefined) {
    return { ok: false, issue: `Two fields have the name ${twice}.` }
  }
  return okValue(Object.fromEntries(used.map((f) => [f.name, f.value])))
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
  items: readonly string[],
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
  existing: readonly string[],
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
