import { describe, expect, test } from "bun:test"

import {
  localSlotKey,
  matchSlot,
  schedulePeriodMs,
  utcCandidateLine,
} from "./slots"

const HOUR = 3_600_000
const at = (iso: string) => new Date(iso)

function minutesOfDay(startIso: string, days = 1): Date[] {
  const start = at(startIso).getTime()
  return Array.from(
    { length: days * 1440 },
    (_, index) => new Date(start + index * 60_000)
  )
}

function keysOverRange(cron: string, zone: string, startIso: string, days = 3) {
  const found: { at: string; key: string }[] = []
  for (const minute of minutesOfDay(startIso, days)) {
    const slot = matchSlot(cron, zone, minute)
    if (slot) found.push({ at: minute.toISOString(), key: slot.key })
  }
  return found
}

describe("localSlotKey", () => {
  test("formats wall time and zone", () => {
    expect(localSlotKey(at("2026-03-29T01:30:00Z"), "Europe/Lisbon")).toBe(
      "2026-03-29T02:30[Europe/Lisbon]"
    )
    expect(localSlotKey(at("2026-01-05T03:30:00Z"), "Asia/Kolkata")).toBe(
      "2026-01-05T09:00[Asia/Kolkata]"
    )
  })
})

describe("matchSlot, plain days", () => {
  test("matches the local minute and nothing else", () => {
    const cron = "0 9 * * *"
    expect(matchSlot(cron, "Asia/Kolkata", at("2026-01-05T03:30:00Z"))).toEqual(
      { key: "2026-01-05T09:00[Asia/Kolkata]", late: false }
    )
    expect(
      matchSlot(cron, "Asia/Kolkata", at("2026-01-05T09:00:00Z"))
    ).toBeNull()
    expect(
      matchSlot(cron, "Asia/Kolkata", at("2026-01-05T03:31:00Z"))
    ).toBeNull()
  })

  test("day of week is read in the local zone", () => {
    // 23:30 Sunday in New York is 04:30 Monday in UTC.
    const cron = "30 23 * * 0"
    expect(
      matchSlot(cron, "America/New_York", at("2026-01-12T04:30:00Z"))?.key
    ).toBe("2026-01-11T23:30[America/New_York]")
    expect(matchSlot(cron, "UTC", at("2026-01-12T04:30:00Z"))).toBeNull()
  })

  test("a minute with seconds still matches by its minute", () => {
    expect(
      matchSlot("0 9 * * *", "UTC", at("2026-01-05T09:00:42.500Z"))
    ).not.toBeNull()
  })
})

describe("DST: Europe/Lisbon", () => {
  const zone = "Europe/Lisbon"

  test("spring: a skipped local time runs once, at the change", () => {
    // 01:00 UTC on 2026-03-29 turns 01:00 local into 02:00 local.
    const found = keysOverRange("30 1 * * *", zone, "2026-03-28T00:00:00Z")
    expect(found).toEqual([
      {
        at: "2026-03-28T01:30:00.000Z",
        key: "2026-03-28T01:30[Europe/Lisbon]",
      },
      {
        at: "2026-03-29T01:00:00.000Z",
        key: "2026-03-29T01:30[Europe/Lisbon]",
      },
      {
        at: "2026-03-30T00:30:00.000Z",
        key: "2026-03-30T01:30[Europe/Lisbon]",
      },
    ])
    expect(
      matchSlot("30 1 * * *", zone, at("2026-03-29T01:00:00Z"))?.late
    ).toBe(true)
  })

  test("spring: a time after the change keeps its wall time", () => {
    const found = keysOverRange("30 2 * * *", zone, "2026-03-28T00:00:00Z")
    expect(found.map((entry) => entry.at)).toEqual([
      "2026-03-28T02:30:00.000Z",
      "2026-03-29T01:30:00.000Z",
      "2026-03-30T01:30:00.000Z",
    ])
  })

  test("spring: a skipped hour with a wildcard minute runs once at the change", () => {
    const found = keysOverRange("*/20 1 * * *", zone, "2026-03-29T00:00:00Z", 1)
    expect(found).toEqual([
      {
        at: "2026-03-29T01:00:00.000Z",
        key: "2026-03-29T01:00[Europe/Lisbon]",
      },
    ])
  })

  test("autumn: a repeated local time has one key for both passes", () => {
    // 01:00 UTC on 2026-10-25 turns 02:00 local into 01:00 local.
    const found = keysOverRange("30 1 * * *", zone, "2026-10-24T00:00:00Z")
    expect(found.filter((entry) => entry.key.startsWith("2026-10-25"))).toEqual(
      [
        {
          at: "2026-10-25T00:30:00.000Z",
          key: "2026-10-25T01:30[Europe/Lisbon]",
        },
        {
          at: "2026-10-25T01:30:00.000Z",
          key: "2026-10-25T01:30[Europe/Lisbon]",
        },
      ]
    )
    expect(new Set(found.map((entry) => entry.key)).size).toBe(found.length - 1)
  })
})

describe("DST: America/New_York", () => {
  const zone = "America/New_York"

  test("spring: 02:30 does not exist and runs at the change", () => {
    // 07:00 UTC on 2026-03-08 turns 02:00 local into 03:00 local.
    const found = keysOverRange("30 2 * * *", zone, "2026-03-07T00:00:00Z")
    expect(found).toEqual([
      {
        at: "2026-03-07T07:30:00.000Z",
        key: "2026-03-07T02:30[America/New_York]",
      },
      {
        at: "2026-03-08T07:00:00.000Z",
        key: "2026-03-08T02:30[America/New_York]",
      },
      {
        at: "2026-03-09T06:30:00.000Z",
        key: "2026-03-09T02:30[America/New_York]",
      },
    ])
  })

  test("spring: when the minute after the change matches too, its own key wins", () => {
    const found = keysOverRange("0 2,3 * * *", zone, "2026-03-08T00:00:00Z", 1)
    expect(found).toEqual([
      {
        at: "2026-03-08T07:00:00.000Z",
        key: "2026-03-08T03:00[America/New_York]",
      },
    ])
  })

  test("autumn: 02:30 exists once, 01:30 twice with one key", () => {
    // 06:00 UTC on 2026-11-01 turns 02:00 local into 01:00 local.
    const once = keysOverRange("30 2 * * *", zone, "2026-11-01T00:00:00Z", 1)
    expect(once.map((entry) => entry.at)).toEqual(["2026-11-01T07:30:00.000Z"])
    const twice = keysOverRange("30 1 * * *", zone, "2026-11-01T00:00:00Z", 1)
    expect(twice).toEqual([
      {
        at: "2026-11-01T05:30:00.000Z",
        key: "2026-11-01T01:30[America/New_York]",
      },
      {
        at: "2026-11-01T06:30:00.000Z",
        key: "2026-11-01T01:30[America/New_York]",
      },
    ])
  })
})

describe("half-hour offsets", () => {
  test("Asia/Kolkata has no DST and a +05:30 offset", () => {
    const found = keysOverRange(
      "15 6 * * *",
      "Asia/Kolkata",
      "2026-03-29T00:00:00Z",
      2
    )
    expect(found.map((entry) => entry.at)).toEqual([
      "2026-03-29T00:45:00.000Z",
      "2026-03-30T00:45:00.000Z",
    ])
  })

  test("Australia/Adelaide spring skips 02:30 and runs it at the change", () => {
    // 16:30 UTC on 2026-10-03 turns 02:00 local into 03:00 local.
    const found = keysOverRange(
      "30 2 * * *",
      "Australia/Adelaide",
      "2026-10-03T00:00:00Z",
      2
    )
    expect(found).toEqual([
      {
        at: "2026-10-03T16:30:00.000Z",
        key: "2026-10-04T02:30[Australia/Adelaide]",
      },
      {
        at: "2026-10-04T16:00:00.000Z",
        key: "2026-10-05T02:30[Australia/Adelaide]",
      },
    ])
  })

  test("Australia/Adelaide autumn repeats 02:30 and keeps one key", () => {
    // 16:30 UTC on 2026-04-04 turns 03:00 local into 02:00 local.
    const found = keysOverRange(
      "30 2 * * *",
      "Australia/Adelaide",
      "2026-04-04T00:00:00Z",
      1
    )
    expect(found).toEqual([
      {
        at: "2026-04-04T16:00:00.000Z",
        key: "2026-04-05T02:30[Australia/Adelaide]",
      },
      {
        at: "2026-04-04T17:00:00.000Z",
        key: "2026-04-05T02:30[Australia/Adelaide]",
      },
    ])
  })
})

describe("utcCandidateLine", () => {
  test("a whole-hour zone keeps the minutes and adds the change minute", () => {
    expect(utcCandidateLine("30 7 * * *", "Europe/Lisbon")).toBe("0,30 * * * *")
    expect(utcCandidateLine("*/15 * * * *", "UTC")).toBe("0,15,30,45 * * * *")
    expect(utcCandidateLine("0 3 * * *", "UTC")).toBe("0 * * * *")
  })

  test("a half-hour zone shifts the minutes", () => {
    expect(utcCandidateLine("0 9 * * *", "Asia/Kolkata")).toBe("30 * * * *")
    expect(utcCandidateLine("15 9 * * *", "Asia/Kolkata")).toBe("45 * * * *")
    expect(utcCandidateLine("30 2 * * *", "Australia/Adelaide")).toBe(
      "0,30 * * * *"
    )
  })

  test("a line with every minute is a star", () => {
    expect(utcCandidateLine("* * * * *", "UTC")).toBe("* * * * *")
  })

  test("covers every real slot on the days of both changes", () => {
    const cases: [string, string, string][] = [
      ["30 1 * * *", "Europe/Lisbon", "2026-03-28T00:00:00Z"],
      ["30 2 * * *", "America/New_York", "2026-03-07T00:00:00Z"],
      ["*/20 1-3 * * *", "America/New_York", "2026-11-01T00:00:00Z"],
      ["45 3 * * *", "Australia/Adelaide", "2026-04-03T00:00:00Z"],
      ["30 2 * * *", "Australia/Adelaide", "2026-10-02T00:00:00Z"],
      ["10 8 * * *", "Asia/Kolkata", "2026-03-29T00:00:00Z"],
      ["30 2 * * *", "Australia/Lord_Howe", "2026-10-03T00:00:00Z"],
    ]
    for (const [cron, zone, start] of cases) {
      const minutes = new Set(
        utcCandidateLine(cron, zone).split(" ")[0]?.split(",").map(Number)
      )
      const found = keysOverRange(cron, zone, start, 3)
      expect(found.length).toBeGreaterThan(0)
      for (const entry of found) {
        const minute = at(entry.at).getUTCMinutes()
        expect(minutes.has(minute) || minutes.size === 0).toBe(true)
      }
    }
  })
})

describe("schedulePeriodMs", () => {
  test("a daily schedule in UTC is 24 hours", () => {
    expect(schedulePeriodMs("0 7 * * *", "UTC")).toBe(24 * HOUR)
  })

  test("a daily schedule with DST is the short day", () => {
    expect(schedulePeriodMs("0 7 * * *", "America/New_York")).toBe(23 * HOUR)
    expect(schedulePeriodMs("0 7 * * *", "Europe/Lisbon")).toBe(23 * HOUR)
  })

  test("a skipped time that collapses onto the change is not a gap", () => {
    expect(schedulePeriodMs("0,30 2 * * *", "America/New_York")).toBe(
      30 * 60_000
    )
  })

  test("an irregular schedule uses its shortest gap", () => {
    expect(schedulePeriodMs("0 9 * * 1-5", "UTC")).toBe(24 * HOUR)
    expect(schedulePeriodMs("0 9,10 * * *", "UTC")).toBe(HOUR)
    expect(schedulePeriodMs("0 8,20 * * 1", "UTC")).toBe(12 * HOUR)
    expect(schedulePeriodMs("0 0 1 * *", "UTC")).toBe(28 * 24 * HOUR)
    expect(schedulePeriodMs("*/15 * * * *", "UTC")).toBe(15 * 60_000)
    expect(schedulePeriodMs("* * * * *", "Asia/Kolkata")).toBe(60_000)
  })

  test("a yearly schedule has a period of a year, so a long catch-up fails", () => {
    const DAY = 24 * HOUR
    expect(schedulePeriodMs("0 0 1 1 *", "UTC")).toBe(365 * DAY)
    expect(schedulePeriodMs("0 0 1 1 *", "UTC")).toBeLessThan(400 * DAY)
  })

  test("a leap-day schedule has a period of four years", () => {
    const DAY = 24 * HOUR
    expect(schedulePeriodMs("0 0 29 2 *", "UTC")).toBe(1461 * DAY)
    expect(schedulePeriodMs("0 0 29 2 *", "UTC")).toBeLessThan(1500 * DAY)
  })

  test("a schedule that never matches has no period", () => {
    expect(schedulePeriodMs("0 0 31 2 *", "UTC")).toBe(Infinity)
  })
})
