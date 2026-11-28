import { describe, expect, test } from "bun:test"
import type { ApiMachineSample } from "@platform/http/api-types"

import {
  agoWords,
  diskState,
  formatBytes,
  sparkline,
  uptimeWords,
} from "./machine-view"

const GIB = 1024 ** 3
const MIB = 1024 ** 2

describe("formatBytes", () => {
  test("use GiB from 1 GiB, with one decimal under 10", () => {
    expect(formatBytes(5.1 * GIB)).toBe("5.1 GiB")
    expect(formatBytes(16 * GIB)).toBe("16 GiB")
    expect(formatBytes(46.4 * GIB)).toBe("46 GiB")
  })
  test("use MiB below 1 GiB, and KiB below 1 MiB", () => {
    expect(formatBytes(184 * MIB)).toBe("184 MiB")
    expect(formatBytes(512 * 1024)).toBe("512 KiB")
    expect(formatBytes(0)).toBe("0 KiB")
  })
})

describe("uptimeWords", () => {
  test("say the two largest units", () => {
    expect(uptimeWords(4 * 3600 + 17 * 60 + 5)).toBe("4h 17m")
    expect(uptimeWords(2 * 86400 + 3 * 3600)).toBe("2d 3h")
    expect(uptimeWords(12 * 60)).toBe("12m")
    expect(uptimeWords(40)).toBe("40s")
  })
})

describe("agoWords", () => {
  test("count seconds, then minutes", () => {
    expect(agoWords(4_200)).toBe("4 s ago")
    expect(agoWords(0)).toBe("0 s ago")
    expect(agoWords(125_000)).toBe("2 min ago")
  })
})

describe("diskState", () => {
  test("a disk under 10 percent free is low", () => {
    expect(diskState({ totalBytes: 100, freeBytes: 9 })).toEqual({
      percent: 9,
      low: true,
    })
    expect(diskState({ totalBytes: 100, freeBytes: 10 }).low).toBe(false)
  })
})

function sample(minute: number, over: Partial<ApiMachineSample> = {}) {
  return {
    at: new Date(Date.UTC(2026, 10, 28, 12, minute)).toISOString(),
    load1: 1,
    freeMemoryBytes: 8 * GIB,
    diskFreeBytes: null,
    dbBytes: null,
    liveRuns: 0,
    queuedRuns: 0,
    ...over,
  } satisfies ApiMachineSample
}

describe("sparkline", () => {
  const end = Date.UTC(2026, 10, 28, 13, 0)
  const windowMs = 60 * 60_000

  test("place the samples by time in a 100 by 40 box", () => {
    const path = sparkline(
      [
        sample(0, { load1: 0 }),
        sample(30, { load1: 2 }),
        sample(60, { load1: 1 }),
      ],
      (s) => s.load1,
      { endMs: end, windowMs, zero: true }
    )
    // x counts from the start of the window. The top of the box is the max.
    expect(path.line).toBe("M0.0 40.0L50.0 2.0L100.0 21.0")
  })

  test("a short history stays at the right", () => {
    const path = sparkline([sample(30), sample(60)], (s) => s.load1, {
      endMs: end,
      windowMs,
      zero: true,
    })
    expect(path.line.startsWith("M50.0")).toBe(true)
  })

  test("a flat series is a line in the middle", () => {
    const path = sparkline([sample(0), sample(60)], (s) => s.load1, {
      endMs: end,
      windowMs,
    })
    expect(path.line).toBe("M0.0 20.0L100.0 20.0")
  })

  test("a null value, or a gap over the limit, breaks the line", () => {
    const path = sparkline(
      [sample(0), sample(5), sample(40), sample(45)],
      () => 1,
      { endMs: end, windowMs, gapMs: 7.5 * 60_000 }
    )
    expect(path.line.match(/M/g)?.length).toBe(2)
    const nulls = sparkline(
      [
        sample(0),
        sample(5, { diskFreeBytes: null }),
        sample(10, { diskFreeBytes: 3 }),
      ],
      (s) => s.diskFreeBytes,
      { endMs: end, windowMs }
    )
    expect(nulls.line.match(/M/g)?.length).toBe(1)
  })

  test("the area closes each piece down to the bottom", () => {
    const path = sparkline(
      [sample(0, { load1: 1 }), sample(60, { load1: 3 })],
      (s) => s.load1,
      {
        endMs: end,
        windowMs,
        zero: true,
      }
    )
    expect(path.area).toBe("M0.0 40.0L0.0 27.3L100.0 2.0L100.0 40.0Z")
  })

  test("no sample gives no path", () => {
    expect(sparkline([], () => 1, { endMs: end, windowMs })).toEqual({
      line: "",
      area: "",
    })
  })
})
