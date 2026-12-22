// The cut of an event over the size limit of an entry (protocol issue 08,
// spec 5.15). A pure function: the thread host stores the whole string of
// each cut in the file store and fills `file` before it appends the event.
import {
  ENTRY_MAX_BYTES,
  eventBytes,
  type Cut,
} from "@jrnxf/agents/chat/protocol"

/** One KiB. */
const KIB = 1024

/** A string under this size is never cut. */
export const CUT_MIN_BYTES = KIB

/** The first cut keeps at most this much of the start of its string. */
const FIRST_HEAD_BYTES = 48 * KIB

/** The first cut keeps at most this much of the end of its string. */
const FIRST_TAIL_BYTES = 8 * KIB

/**
 * The most cuts of one event. In practice three strings of an event get
 * long (spec 5.15), and the cap keeps the work of one event short.
 */
export const MAX_CUTS = 16

/** A cut keeps the start and the end of its string, 6 parts to 1. */
const HEAD_PARTS = 6
const TAIL_PARTS = 1

/**
 * The room of the id of a file in a cut: the runner fills `file` after the
 * cut, so the cut counts each one as an id of 64 characters.
 */
const FILE_PLACEHOLDER = "0".repeat(64)

/** One cut string, with the whole value that the file store keeps. */
export type CutPart = {
  path: (string | number)[]
  bytes: number
  whole: string
}

export type CutOutcome<T> = {
  /**
   * The event cut until it fits, with `cut`. An event that still does not
   * fit keeps each cut that it got. An event with no cut is the event as
   * it came.
   */
  event: T
  /** The whole string of each cut, in the order of `cut`. */
  parts: CutPart[]
}

const encoder = new TextEncoder()

function utf8Bytes(text: string): number {
  return encoder.encode(text).byteLength
}

/** The bytes that one code point takes in the JSON of a string, in UTF-8. */
function jsonBytesOf(code: number): number {
  if (code === 0x22 || code === 0x5c) return 2
  if (code < 0x20) {
    // \b \t \n \f \r get a short escape, the other control characters \uXXXX.
    return code === 8 || code === 9 || code === 10 || code === 12 || code === 13
      ? 2
      : 6
  }
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  // JSON.stringify writes a lone surrogate as \uXXXX.
  if (code >= 0xd800 && code <= 0xdfff) return 6
  if (code < 0x10000) return 3
  return 4
}

/** The end of the longest start of `text` whose JSON fits `budget` bytes. */
function headEnd(text: string, budget: number): number {
  let used = 0
  let index = 0
  while (index < text.length) {
    const code = text.codePointAt(index) ?? 0
    const cost = jsonBytesOf(code)
    if (used + cost > budget) break
    used += cost
    index += code > 0xffff ? 2 : 1
  }
  return index
}

/**
 * The start of the longest end of `text` whose JSON fits `budget` bytes. It
 * stops at `floor`, the end of the start that the cut keeps.
 */
function tailStart(text: string, budget: number, floor: number): number {
  let used = 0
  let index = text.length
  while (index > floor) {
    // A low surrogate after a high one is the second half of one character.
    const low = text.charCodeAt(index - 1)
    const high = index - 2 >= floor ? text.charCodeAt(index - 2) : 0
    const pair =
      low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff
    const code = pair ? (text.codePointAt(index - 2) ?? 0) : low
    const cost = jsonBytesOf(code)
    if (used + cost > budget) break
    used += cost
    index -= pair ? 2 : 1
  }
  return index
}

/** A size for the cut line: `412 KB`, `1.5 MB`. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}

/** The line between the start and the end that a cut keeps. */
export function cutLine(bytes: number): string {
  return `\n[… ${sizeLabel(bytes)} cut …]\n`
}

/** The JSON bytes of the inside of a string, with no quotes. */
function innerJsonBytes(text: string): number {
  return utf8Bytes(JSON.stringify(text)) - 2
}

/**
 * The string cut to keep at most `head` and `tail` JSON bytes of its start
 * and its end, with the cut line between them. Null when that keeps it all.
 */
function cutString(text: string, head: number, tail: number): string | null {
  const end = headEnd(text, head)
  const start = tailStart(text, tail, end)
  if (start <= end) return null
  const kept = text.slice(0, end) + text.slice(start)
  return (
    text.slice(0, end) +
    cutLine(utf8Bytes(text) - utf8Bytes(kept)) +
    text.slice(start)
  )
}

/**
 * The string cut to fit `room` JSON bytes with its cut line, keeping at
 * least 1 KiB. The size label of the line is at most that of the whole
 * string, and the loop takes a few bytes more when it is not.
 */
function roomCut(text: string, bytes: number, room: number): string | null {
  let keep = Math.max(room - innerJsonBytes(cutLine(bytes)), CUT_MIN_BYTES)
  let done: string | null = null
  for (let tries = 0; tries < 4; tries += 1) {
    const tail = Math.floor((keep * TAIL_PARTS) / (HEAD_PARTS + TAIL_PARTS))
    done = cutString(text, keep - tail, tail)
    if (done === null) return null
    const extra = innerJsonBytes(done) - room
    if (extra <= 0 || keep <= CUT_MIN_BYTES) return done
    keep = Math.max(keep - extra, CUT_MIN_BYTES)
  }
  return done
}

/**
 * The name of the file of a cut string: the event type and the path, such
 * as `tool.result-output.txt`. A key of the path can hold any character, so
 * each `/`, control character, format character (a bidi control among
 * them) and line or paragraph separator becomes `_`, and the name stays
 * under the limit of a name of the file store.
 */
export function cutFileName(type: string, path: (string | number)[]): string {
  const base = [type, ...path]
    .join("-")
    .replace(/[/\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "_")
  return `${[...base].slice(0, 200).join("")}.txt`
}

type Leaf = { path: (string | number)[]; text: string; bytes: number }

/** Each string value of the event, with its path. Keys are not values. */
function leaves(value: unknown, path: (string | number)[], out: Leaf[]) {
  if (typeof value === "string") {
    out.push({ path, text: value, bytes: innerJsonBytes(value) })
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      leaves(item, [...path, index], out)
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      leaves(item, [...path, key], out)
    }
  }
}

function setAt(
  root: Record<string, unknown>,
  path: (string | number)[],
  text: string,
) {
  let node: unknown = root
  for (const key of path.slice(0, -1)) {
    node = (node as Record<string | number, unknown>)[key]
  }
  const last = path.at(-1)
  if (last !== undefined)
    (node as Record<string | number, unknown>)[last] = text
}

/** The bytes of one cut in the JSON of `cut`, with the id of its file. */
function cutEntryBytes(path: (string | number)[], bytes: number): number {
  return eventBytes({ path, bytes, file: FILE_PLACEHOLDER })
}

/**
 * The least bytes that a later cut can leave of its string, with its cut
 * in the list: 1 KiB, the cut line, the cut and its comma. A string that a
 * cut cannot make smaller keeps all of its bytes.
 */
function leastBytes(leaf: Leaf, bytes: number): number {
  const cut = CUT_MIN_BYTES + innerJsonBytes(cutLine(bytes))
  return Math.min(leaf.bytes, cut + cutEntryBytes(leaf.path, bytes) + 1)
}

/**
 * Cuts an event over the size limit until it fits (spec 5.15). It cuts the
 * longest string first, then the next one, at most `MAX_CUTS` strings. A
 * cut keeps the start and the end of its string, 6 parts to 1, with the cut
 * line between them. The first cut keeps at most 48 KiB and 8 KiB, and
 * leaves 1 KiB to each later string that it can cut. A later cut keeps the
 * room that is left, at least 1 KiB. A string under 1 KiB is never cut, a
 * cut never splits a character, and a cut that would not make the event
 * smaller is no cut. An event that still does not fit goes on with the
 * cuts that it got. Each `file` of the cut is null: the host fills it.
 */
export function cutEvent<T extends { type: string }>(
  event: T,
  limit = ENTRY_MAX_BYTES,
): CutOutcome<T> {
  // A UTF-16 unit of the JSON takes at most 3 bytes of UTF-8, so most
  // events skip the count of their bytes.
  const json = JSON.stringify(event)
  if (json.length * 3 <= limit) return { event, parts: [] }
  // The size of the event, kept up to date with each cut, so that the
  // work stays linear in the size of the event.
  let size = utf8Bytes(json)
  if (size <= limit) return { event, parts: [] }
  // A copy with JSON values only, as the store writes it.
  const copy = JSON.parse(json) as Record<string, unknown>
  const found: Leaf[] = []
  leaves(copy, [], found)
  const longest = found
    .map((leaf) => ({ leaf, bytes: utf8Bytes(leaf.text) }))
    .filter((one) => one.bytes >= CUT_MIN_BYTES)
    .toSorted((a, b) => b.leaf.bytes - a.leaf.bytes)
    .slice(0, MAX_CUTS)
  const cuts: Cut[] = []
  const parts: CutPart[] = []
  // The bytes of `,"cut":[...]` in the event, with each file as an id: the
  // size of the list as it will be in the log.
  let listBytes = 0

  for (const [index, { leaf, bytes }] of longest.entries()) {
    if (size + listBytes <= limit) break
    const entry = cutEntryBytes(leaf.path, bytes)
    // `,"cut":[` and `]` with the first cut, a comma with each later one.
    const nextList = listBytes + entry + (cuts.length === 0 ? 9 : 1)
    // The room for this string, with its cut in the list.
    const room = limit - (size - leaf.bytes) - nextList
    let done: string | null
    if (parts.length === 0) {
      // The first cut leaves to each later string the least that its cut
      // keeps, so that the event can fit after all of them.
      let budget = room
      for (const later of longest.slice(index + 1)) {
        budget += later.leaf.bytes - leastBytes(later.leaf, later.bytes)
      }
      done = cutString(leaf.text, FIRST_HEAD_BYTES, FIRST_TAIL_BYTES)
      if (done === null || innerJsonBytes(done) > budget) {
        done = roomCut(leaf.text, bytes, budget)
      }
    } else {
      done = roomCut(leaf.text, bytes, room)
    }
    // A cut that keeps the whole string is no cut.
    if (done === null) continue
    // A cut whose string and cut take as much as the whole string, or more,
    // does not make the event smaller: the string keeps all of its text.
    const doneBytes = innerJsonBytes(done)
    if (doneBytes + nextList - listBytes >= leaf.bytes) continue
    setAt(copy, leaf.path, done)
    size += doneBytes - leaf.bytes
    listBytes = nextList
    cuts.push({ path: leaf.path, bytes, file: null })
    parts.push({ path: leaf.path, bytes, whole: leaf.text })
  }
  if (parts.length === 0) return { event, parts: [] }
  return { event: { ...copy, cut: cuts } as unknown as T, parts }
}
