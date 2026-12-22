// The tail read and the history pages (thread protocol spec 5.13 and 5.14):
// the turn starts of a log, the query values of both paths, the answer of a
// page, and where a tail or a page starts. Pure functions: the runner, the
// hub copy, the fake source and the tests all call them, so each source
// cuts a log at the same places.
import { z } from "zod"

import { frameBytes, MAX_BATCH_BYTES } from "./line"
import { apiGapSchema, cursorSchema } from "./schema"
import {
  entrySchema,
  firstGap,
  formatCursor,
  parseCursor,
  type Entry,
  type LogCursor,
} from "./thread"

/**
 * The most bytes of a history page before it stops at a turn start: the
 * size of a batch of the line (`MAX_BATCH_BYTES`).
 */
export const PAGE_MAX_BYTES = MAX_BATCH_BYTES

/** The turns of a page when the query leaves `turns` out. */
export const PAGE_TURNS_DEFAULT = 5

/** The most turns that one page may ask for. */
export const PAGE_TURNS_MAX = 20

/** The `tail` of a thread view: the last turn and the one before it. */
export const VIEW_TAIL = 1

/** The `gap` frame of a thread stream, as `apiGapSchema` checks it. */
export const gapFrameSchema = apiGapSchema

/**
 * The answer of `GET /v1/threads/:thread/history`. `entries` are a range of
 * `seq` with no hole, up to the entry before the cursor. `before` is the
 * cursor before the first entry, or null when the page starts at `seq` 1.
 * `turns` is the count of turn starts before the page.
 */
export const historyPageSchema = z
  .looseObject({
    entries: z.array(entrySchema),
    before: cursorSchema.nullable(),
    turns: z.number().int().nonnegative(),
  })
  .superRefine((page, ctx) => {
    const first = page.entries[0]
    if (first === undefined) return
    const gap = firstGap(page.entries, first.seq - 1)
    if (gap !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["entries", gap.index, "seq"],
        message: `A page has no hole: this entry must have seq ${gap.expected}.`,
      })
    }
    const before = page.before === null ? null : parseCursor(page.before)
    const expected = before === null ? 0 : before.seq
    if (page.before !== null && before === null) return
    if (first.seq !== expected + 1) {
      ctx.addIssue({
        code: "custom",
        path: ["entries", 0, "seq"],
        message: `The first entry of this page must have seq ${expected + 1}.`,
      })
    }
  })
export type HistoryPage = z.infer<typeof historyPageSchema>

/**
 * The `seq` of each turn start, in `seq` order: the first entry of each
 * `turn` id. An entry with no turn starts none.
 */
export function turnStarts(
  entries: Iterable<{ seq: number; turn?: string | null }>,
): number[] {
  const first = new Map<string, number>()
  for (const { seq, turn } of entries) {
    if (turn === undefined || turn === null) continue
    const known = first.get(turn)
    if (known === undefined || seq < known) first.set(turn, seq)
  }
  return [...first.values()].toSorted((a, b) => a - b)
}

/** A query value, or the sentence of a `query_invalid` answer. */
export type QueryValue<T> =
  | { ok: true; value: T }
  | { ok: false; message: string }

const WHOLE = /^(0|[1-9]\d*)$/

/** `tail=`: null when the query leaves it out, else a whole number from 0. */
export function readTail(text: string | null): QueryValue<number | null> {
  if (text === null) return { ok: true, value: null }
  const value = Number(text)
  if (!WHOLE.test(text) || !Number.isSafeInteger(value)) {
    return { ok: false, message: "tail must be a whole number from 0." }
  }
  return { ok: true, value }
}

/** `turns=` of a page: 1 to 20, and 5 when the query leaves it out. */
export function readPageTurns(text: string | null): QueryValue<number> {
  if (text === null) return { ok: true, value: PAGE_TURNS_DEFAULT }
  const value = Number(text)
  if (!WHOLE.test(text) || value < 1 || value > PAGE_TURNS_MAX) {
    return {
      ok: false,
      message: `turns must be a whole number from 1 to ${PAGE_TURNS_MAX}.`,
    }
  }
  return { ok: true, value }
}

/**
 * The last turn starts before a `seq`: at most `n` of them, in `seq` order,
 * and the count of turn starts before the first of them.
 */
export type LastStarts = { starts: number[]; earlier: number }

/** `LastStarts` from each turn start of a log, in `seq` order. */
export function lastStarts(
  starts: readonly number[],
  before: number,
  n: number,
): LastStarts {
  const held = starts.filter((seq) => seq < before)
  const picked = n < 1 ? [] : held.slice(-n)
  return { starts: picked, earlier: held.length - picked.length }
}

/**
 * The first `seq` of a tail or a page: the oldest of the picked turn starts.
 * With no turn start before it, `seq` 1, so the entries before the first
 * turn (such as `thread.start`) come with it and no `gap` or page is left
 * for them alone.
 */
export function rangeStart(found: LastStarts): number {
  return found.earlier === 0 ? 1 : (found.starts[0] ?? 1)
}

/**
 * Where the byte stop of a page cuts it (spec 5.14): the page goes back from
 * `to` one turn at a time, and stops at the first turn start where it passes
 * `maxBytes`. The turn that passes stays whole, so a page holds at least
 * one turn start. `sizes` holds the bytes of each entry from `from` to `to`,
 * and `starts` the turn starts in that range.
 */
export function cutPage(input: {
  from: number
  sizes: readonly number[]
  starts: readonly number[]
  maxBytes?: number
}): number {
  const { from, sizes, starts } = input
  const max = input.maxBytes ?? PAGE_MAX_BYTES
  const to = from + sizes.length - 1
  let bytes = 0
  let end = to
  for (const start of starts.filter((s) => s >= from && s <= to).toReversed()) {
    for (let seq = start; seq <= end; seq++) bytes += sizes[seq - from] ?? 0
    end = start - 1
    if (bytes > max) return start
  }
  return from
}

/** The bytes of an entry in a page: its JSON, as UTF-8. */
export function entryBytes(entry: Entry): number {
  return frameBytes(entry)
}

/** A log in memory: its id and its entries from `seq` 1, in order. */
type MemoryLog = { id: string; entries: readonly Entry[] }

/**
 * The tail of a log in memory (spec 5.13): the entries from the start of the
 * turn `tail` turns before the last one, and the `gap`, or null when the
 * tail reaches `seq` 1.
 */
export function tailOf(
  log: MemoryLog,
  tail: number,
): { entries: Entry[]; gap: { before: LogCursor; turns: number } | null } {
  const found = lastStarts(
    turnStarts(log.entries),
    Number.POSITIVE_INFINITY,
    tail + 1,
  )
  const from = rangeStart(found)
  return {
    entries: log.entries.slice(from - 1),
    gap:
      from <= 1
        ? null
        : { before: { log: log.id, seq: from - 1 }, turns: found.earlier },
  }
}

/**
 * A history page of a log in memory (spec 5.14): the entries up to the
 * entry `before`, from the start of the turn `turns` turns back, cut by the
 * byte stop.
 */
export function pageOf(
  log: MemoryLog,
  before: number,
  turns: number,
  maxBytes = PAGE_MAX_BYTES,
): HistoryPage {
  const all = turnStarts(log.entries)
  const found = lastStarts(all, before + 1, turns)
  const from = Math.min(rangeStart(found), before + 1)
  const range = log.entries.slice(from - 1, before)
  const first = cutPage({
    from,
    sizes: range.map(entryBytes),
    starts: found.starts,
    maxBytes,
  })
  return {
    entries: range.slice(first - from),
    before: first <= 1 ? null : formatCursor({ log: log.id, seq: first - 1 }),
    turns: all.filter((seq) => seq < first).length,
  }
}
