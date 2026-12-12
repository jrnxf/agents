// The time of a reminder as a caller writes it (reminders spec 4.7): an ISO
// 8601 time with an offset, or a duration from now such as `20m`, `2d` or
// `1d6h`. The remind tool and the CLI share it, so this file imports no npm
// package.

const MINUTE = 60_000
const unitMs = { d: 24 * 60 * MINUTE, h: 60 * MINUTE, m: MINUTE } as const

const durationPattern = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?$/
// A date, a time and an offset: `Z` or `+02:00`. A time with no
// offset is local to a clock that the caller cannot see, so it is refused.
const isoPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i

/** The sentence of a time that this parser refuses. */
export const atHelp =
  'Write the time as ISO 8601 with an offset, such as "2026-12-12T09:00:00+01:00", or as a duration from now, such as "20m", "2d" or "1d6h".'

/**
 * True when the date and the time name a real moment. `new Date` rolls
 * 2026-02-31 on to 2026-03-03, so the fields are checked first.
 */
function fieldsExist(text: string): boolean {
  const [year, month, day, hour, minute, second = 0] = [
    ...text.matchAll(/\d+/g),
  ]
    .slice(0, 6)
    .map(Number)
  if (year === undefined || month === undefined || day === undefined) {
    return false
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    (hour ?? 0) <= 23 &&
    (minute ?? 0) <= 59 &&
    second <= 59
  )
}

/** The time that `at` names. Throws an Error that says how to write it. */
export function parseAt(at: string, now: Date): Date {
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
  if (isoPattern.test(text) && fieldsExist(text)) {
    const time = new Date(text)
    if (!Number.isNaN(time.getTime())) return time
  }
  throw new Error(`The time "${at}" is not valid. ${atHelp}`)
}
