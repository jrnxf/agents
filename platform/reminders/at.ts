// The time of a reminder as a caller writes it (reminders spec 4.7): an ISO
// 8601 time with an offset, or a duration from now such as `20m`, `2d` or
// `1d6h`. The remind tool and the CLI share it, so this file imports no npm
// package.

const MINUTE = 60_000
const unitMs = { d: 24 * 60 * MINUTE, h: 60 * MINUTE, m: MINUTE } as const

const durationPattern = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/
// A date, a time and an offset: `Z` or `+02:00`. For a run or the API, a
// time with no offset is local to a clock that the caller cannot see, so it
// is refused. The CLI reads it in the time zone of its own machine.
const isoPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i
const localPattern = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/i

/** The sentence of a time that this parser refuses. */
export const atHelp =
  'Write the time as ISO 8601 with an offset, such as "2026-12-12T09:00:00+01:00", or as a duration from now, such as "20m", "2d" or "1d6h".'

/** The same sentence for a caller that reads a time with no offset locally. */
const localHelp =
  'Write the time as a date and a time, such as "2026-12-12T09:00" in the time zone of this machine or "2026-12-12T09:00+01:00", or as a duration from now, such as "20m", "2d" or "1d6h".'

type Fields = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  ms: number
}

/**
 * The fields of a date and a time that the patterns matched, or null when
 * they name no real moment. `new Date` rolls 2026-02-31 on to 2026-03-03, so
 * the fields are checked first.
 */
function fieldsOf(text: string): Fields | null {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?/i.exec(
      text,
    )
  if (match === null) return null
  const [, year, month, day, hour, minute, second = "0", fraction = "0"] = match
  const fields = {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: Number(second),
    ms: Math.floor(Number(`0.${fraction}`) * 1000),
  }
  const daysInMonth = new Date(
    Date.UTC(fields.year, fields.month, 0),
  ).getUTCDate()
  const real =
    fields.month >= 1 &&
    fields.month <= 12 &&
    fields.day >= 1 &&
    fields.day <= daysInMonth &&
    fields.hour <= 23 &&
    fields.minute <= 59 &&
    fields.second <= 59
  return real ? fields : null
}

/** True when `at` is a duration from now, such as `20m` or `1d6h`. */
export function isDuration(at: string): boolean {
  const text = at.trim()
  return text !== "" && durationPattern.test(text)
}

/**
 * A time with no offset, in the time zone of this process. Null when the
 * clock skips it, as in the hour that a change to summer time leaves out.
 */
function localTimeOf(fields: Fields): Date | null {
  const time = new Date(
    fields.year,
    fields.month - 1,
    fields.day,
    fields.hour,
    fields.minute,
    fields.second,
    fields.ms,
  )
  return time.getHours() === fields.hour && time.getMinutes() === fields.minute
    ? time
    : null
}

/**
 * The time that `at` names. Throws an Error that says how to write it. With
 * `localTime`, a time with no offset is read in the time zone of this
 * process, as the CLI needs.
 */
export function parseAt(
  at: string,
  now: Date,
  options: { localTime?: boolean } = {},
): Date {
  const text = at.trim()
  const duration = durationPattern.exec(text)
  if (duration !== null && text !== "") {
    const [, days = "0", hours = "0", minutes = "0"] = duration
    const ms =
      Number(days) * unitMs.d +
      Number(hours) * unitMs.h +
      Number(minutes) * unitMs.m
    return new Date(now.getTime() + ms)
  }
  if (isoPattern.test(text) && fieldsOf(text) !== null) {
    const time = new Date(text)
    if (!Number.isNaN(time.getTime())) return time
  }
  if (options.localTime === true && localPattern.test(text)) {
    const fields = fieldsOf(text)
    // The fields, not a parse of the text: a string parse of a date-time
    // with no offset differs between engines.
    const time = fields === null ? null : localTimeOf(fields)
    if (time !== null) return time
    if (fields !== null) {
      throw new Error(
        `The time "${at}" does not exist on the clock of this machine, as the clock skips it for summer time. Write a time with an offset.`,
      )
    }
  }
  const help = options.localTime === true ? localHelp : atHelp
  throw new Error(`The time "${at}" is not valid. ${help}`)
}
