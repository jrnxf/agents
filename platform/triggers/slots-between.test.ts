import { describe, expect, test } from "bun:test"

import { schedule } from "../define"
import { slotsBetween } from "./schedule"
import { matchSlot } from "./slots"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

// The first version of the scan: every minute of the range, one `matchSlot`
// call each. The walk over the fields must give the same list.
function minuteByMinute(
  cron: string,
  timeZone: string,
  from: number,
  before: number
) {
  const slots: { at: number; key: string }[] = []
  for (
    let at = Math.floor(from / MINUTE) * MINUTE + MINUTE;
    at < before;
    at += MINUTE
  ) {
    const match = matchSlot(cron, timeZone, new Date(at))
    if (match) slots.push({ at, key: match.key })
  }
  return slots
}

function trigger(cron: string, timeZone: string) {
  return schedule({ cron, timeZone, catchUp: "1m" })
}

const crons = [
  "30 2 * * *",
  "0,30 2 * * *",
  "* 2 * * *",
  "*/15 1-3 * * *",
  "0 * * * *",
  "30 1 * * *",
  "0 0 * * 0",
  "15 3 * * 1-5",
  "0 12 28-31 * *",
]

// The days of the spring and the autumn change of 2026, three days around each.
const cases: { zone: string; days: string[] }[] = [
  { zone: "Europe/Lisbon", days: ["2026-03-29", "2026-10-25"] },
  { zone: "Europe/Berlin", days: ["2026-03-29", "2026-10-25"] },
  { zone: "America/New_York", days: ["2026-03-08", "2026-11-01"] },
  { zone: "Australia/Adelaide", days: ["2026-04-05", "2026-10-04"] },
  { zone: "Asia/Kolkata", days: ["2026-03-29"] },
  { zone: "UTC", days: ["2026-03-29"] },
]

describe("slotsBetween equals the scan of every minute", () => {
  for (const { zone, days } of cases) {
    for (const day of days) {
      test(`${zone} around ${day}`, () => {
        const middle = Date.parse(`${day}T00:00:00Z`)
        for (const cron of crons) {
          const from = middle - 2 * DAY
          const before = middle + 3 * DAY
          expect(slotsBetween(trigger(cron, zone), from, before)).toEqual(
            minuteByMinute(cron, zone, from, before)
          )
        }
      })
    }
  }

  test("a range that starts between the two passes of an autumn hour", () => {
    // 02:30 in Berlin occurs at 00:30Z and at 01:30Z on 2026-10-25.
    const from = Date.parse("2026-10-25T00:45:00Z")
    const before = Date.parse("2026-10-25T03:00:00Z")
    for (const cron of ["30 2 * * *", "* 2 * * *"]) {
      const found = slotsBetween(trigger(cron, "Europe/Berlin"), from, before)
      expect(found).toEqual(minuteByMinute(cron, "Europe/Berlin", from, before))
    }
  })

  test("a range that ends at the change minute of a spring change", () => {
    const change = Date.parse("2026-03-29T01:00:00Z")
    for (const before of [change - MINUTE, change, change + MINUTE]) {
      const from = change - 3 * 60 * MINUTE
      expect(
        slotsBetween(trigger("30 2 * * *", "Europe/Berlin"), from, before)
      ).toEqual(minuteByMinute("30 2 * * *", "Europe/Berlin", from, before))
    }
  })

  test("an empty range gives no slot", () => {
    const at = Date.parse("2026-06-10T00:00:00Z")
    expect(slotsBetween(trigger("* * * * *", "UTC"), at, at)).toEqual([])
  })

  test("every minute over 30 days is fast", () => {
    const before = Date.parse("2026-06-30T00:00:00Z")
    const from = before - 30 * DAY
    const started = performance.now()
    const slots = slotsBetween(
      trigger("* * * * *", "Europe/Berlin"),
      from,
      before
    )
    const took = performance.now() - started
    expect(slots).toHaveLength(30 * 1440 - 1)
    // The scan of every minute took about 130 ms on a laptop.
    expect(took).toBeLessThan(500)
  })
})
