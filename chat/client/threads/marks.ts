// The local marks of this device (desktop shell spec 5.22): the seen mark of
// each thread and the snooze of each Mac thread. The wire has no snooze, and
// the seen path waits on protocol question 7.5, so the core keeps both here,
// behind a storage port that the app gives: `localStorage` in the window, a
// store of the phone later.
import { z } from "zod"

/**
 * Where the marks live. Sync, as `localStorage` is. A port that throws (a
 * private window, a full disk) loses the marks of this session only.
 */
export type StoragePort = {
  get(key: string): string | null
  set(key: string, value: string): void
}

/** A storage port in memory, for tests and for a device with no store. */
export function memoryStorage(): StoragePort {
  const values = new Map<string, string>()
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value)
    },
  }
}

/** The key of the marks in the storage port. */
export const MARKS_KEY = "agents.threads.marks.v1"

/**
 * A snooze: until when, and the last `seq` of the thread when the owner
 * snoozed it, so a new turn after it ends the snooze.
 */
export type Snooze = { until: number; seq: number }

const marksSchema = z.object({
  seen: z.record(z.string(), z.number().int().nonnegative()).catch({}),
  snoozes: z
    .record(
      z.string(),
      z.object({
        until: z.number(),
        seq: z.number().int().nonnegative(),
      }),
    )
    .catch({}),
})

export type LocalMarks = {
  /** The seen mark of each thread, by id. */
  readonly seen: Readonly<Record<string, number>>
  /** The snooze of each Mac thread, by id. */
  readonly snoozes: Readonly<Record<string, Snooze>>
}

export const NO_MARKS: LocalMarks = { seen: {}, snoozes: {} }

/** The marks in the port, or none when it holds none or holds junk. */
export function readMarks(storage: StoragePort): LocalMarks {
  let text: string | null = null
  try {
    text = storage.get(MARKS_KEY)
  } catch {
    return NO_MARKS
  }
  if (text === null) return NO_MARKS
  try {
    const parsed = marksSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : NO_MARKS
  } catch {
    return NO_MARKS
  }
}

export function writeMarks(storage: StoragePort, marks: LocalMarks): void {
  try {
    storage.set(MARKS_KEY, JSON.stringify(marks))
  } catch {
    // The marks stay in memory for this session.
  }
}

/** The marks with a seen mark for a thread. The mark only grows. */
export function withSeen(
  marks: LocalMarks,
  thread: string,
  seq: number,
): LocalMarks {
  if ((marks.seen[thread] ?? 0) >= seq) return marks
  return { ...marks, seen: { ...marks.seen, [thread]: seq } }
}

/** The marks with a snooze, less each snooze whose time has passed. */
export function withSnooze(
  marks: LocalMarks,
  thread: string,
  snooze: Snooze | null,
  now: number,
): LocalMarks {
  const snoozes: Record<string, Snooze> = {}
  for (const [id, held] of Object.entries(marks.snoozes)) {
    if (id !== thread && held.until > now) snoozes[id] = held
  }
  if (snooze !== null) snoozes[thread] = snooze
  return { ...marks, snoozes }
}

/**
 * Whether a snooze holds now. It ends at its time, or when a new turn starts
 * in the thread (spec 5.17). The summary names no turn, so a `seq` past the
 * one of the snooze counts as one: a thread that needs you gets no entry
 * until a turn starts. This also holds when the app missed the frame of the
 * running turn and sees the thread wait again.
 */
export function snoozeHolds(
  snooze: Snooze | null | undefined,
  thread: { seq: number },
  now: number,
): boolean {
  if (snooze == null || snooze.until <= now) return false
  return thread.seq <= snooze.seq
}

/** "Snooze until tomorrow": 09:00 of the next day, in the local time zone. */
export function tomorrowMorning(now: number): number {
  const date = new Date(now)
  date.setDate(date.getDate() + 1)
  date.setHours(9, 0, 0, 0)
  return date.getTime()
}
