import { describe, expect, test } from "bun:test"
import type { ApiMachineSample } from "@platform/http/api-types"

import {
  agoWords,
  diskState,
  formatBytes,
  sparkBars,
  sparkline,
  uptimeLine,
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
  const span = { endMs: end, windowMs }

  test("one point for each part of the window, in a 100 by 40 box", () => {
    const path = sparkline(
      [
        sample(0, { load1: 0 }),
        sample(30, { load1: 2 }),
        sample(60, { load1: 1 }),
      ],
      (s) => s.load1,
      { ...span, buckets: 3, zero: true }
    )
    // The parts stand from left to right. The line keeps 4 from each edge.
    expect(path.line).toBe("M0.0 36.0L50.0 4.0L100.0 20.0")
  })

  test("a part keeps its highest sample, or its lowest", () => {
    const samples = [
      sample(0, { load1: 1 }),
      sample(10, { load1: 3 }),
      sample(40, { load1: 2 }),
      sample(50, { load1: 0.5 }),
    ]
    const options = { ...span, buckets: 2, zero: true }
    expect(sparkline(samples, (s) => s.load1, options).line).toBe(
      "M0.0 4.0L100.0 14.7"
    )
    expect(
      sparkline(samples, (s) => s.load1, { ...options, keep: "min" }).line
    ).toBe("M0.0 4.0L100.0 20.0")
  })

  test("many samples that jump give a calm line, not a comb", () => {
    // 5 minutes apart, low and high in turn: each part keeps its peak.
    const samples = Array.from({ length: 13 }, (_, i) =>
      sample(i * 5, { load1: i % 2 ? 2 : 0.2 })
    )
    const path = sparkline(samples, (s) => s.load1, {
      ...span,
      buckets: 4,
      zero: true,
    })
    expect(path.line).toBe("M0.0 4.0L33.3 4.0L66.7 4.0L100.0 4.0")
  })

  test("a short history stays at the right", () => {
    const path = sparkline([sample(50), sample(55)], (s) => s.load1, {
      ...span,
      buckets: 4,
      zero: true,
    })
    // One part is a dot: a line to its own place.
    expect(path.line).toBe("M100.0 4.0L100.0 4.0")
  })

  test("a flat series is a line in the middle", () => {
    const path = sparkline([sample(0), sample(59)], (s) => s.load1, {
      ...span,
      buckets: 2,
    })
    expect(path.line).toBe("M0.0 20.0L100.0 20.0")
  })

  test("with a zero baseline, a series of zeros is a line at the bottom", () => {
    const path = sparkline(
      [sample(0, { load1: 0 }), sample(59, { load1: 0 })],
      (s) => s.load1,
      { ...span, buckets: 2, zero: true }
    )
    expect(path.line).toBe("M0.0 36.0L100.0 36.0")
  })

  test("a trend that changes by under a tenth stays near the middle", () => {
    const path = sparkline(
      [
        sample(0, { freeMemoryBytes: 100 }),
        sample(59, { freeMemoryBytes: 101 }),
      ],
      (s) => s.freeMemoryBytes,
      { ...span, buckets: 2 }
    )
    expect(path.line).toBe("M0.0 21.6L100.0 18.4")
    // A change over a tenth takes the whole box.
    const wide = sparkline(
      [
        sample(0, { freeMemoryBytes: 100 }),
        sample(59, { freeMemoryBytes: 50 }),
      ],
      (s) => s.freeMemoryBytes,
      { ...span, buckets: 2 }
    )
    expect(wide.line).toBe("M0.0 4.0L100.0 36.0")
  })

  test("an amount under its least top stays low", () => {
    const path = sparkline(
      [sample(0, { load1: 0.5 }), sample(59, { load1: 0.5 })],
      (s) => s.load1,
      { ...span, buckets: 2, zero: true, top: 1 }
    )
    expect(path.line).toBe("M0.0 20.0L100.0 20.0")
  })

  test("a part with no sample, or with no value, breaks the line", () => {
    const path = sparkline(
      [sample(0), sample(10), sample(40), sample(50)],
      (s) => s.load1,
      { ...span, buckets: 6 }
    )
    expect(path.line).toBe("M0.0 20.0L20.0 20.0M80.0 20.0L100.0 20.0")
    const nulls = sparkline(
      [
        sample(0, { diskFreeBytes: 3 }),
        sample(25, { diskFreeBytes: null }),
        sample(50, { diskFreeBytes: 3 }),
      ],
      (s) => s.diskFreeBytes,
      { ...span, buckets: 3 }
    )
    expect(nulls.line.match(/M/g)?.length).toBe(2)
  })

  test("the area closes each piece down to the bottom", () => {
    const path = sparkline(
      [sample(0, { load1: 1 }), sample(59, { load1: 3 })],
      (s) => s.load1,
      { ...span, buckets: 2, zero: true }
    )
    expect(path.area).toBe("M0.0 40.0L0.0 25.3L100.0 4.0L100.0 40.0Z")
  })

  test("no sample gives no path", () => {
    expect(sparkline([], () => 1, { ...span, buckets: 4 })).toEqual({
      line: "",
      area: "",
    })
  })
})

describe("sparkBars", () => {
  const span = {
    endMs: Date.UTC(2026, 10, 28, 13, 0),
    windowMs: 60 * 60_000,
    buckets: 4,
  }
  const samples = [
    sample(0, { liveRuns: 1 }),
    sample(5, { liveRuns: 3 }),
    sample(20, { liveRuns: 0 }),
    sample(50, { liveRuns: 2 }),
  ]

  test("a bar is the peak of its part, as a share of the highest", () => {
    // The third quarter has no sample, so it has no bar.
    expect(sparkBars(samples, (s) => s.liveRuns, span)).toEqual([
      1,
      0,
      null,
      2 / 3,
    ])
  })

  test("a top over the peak is the height of the chart", () => {
    expect(sparkBars(samples, (s) => s.liveRuns, { ...span, top: 4 })).toEqual([
      0.75,
      0,
      null,
      0.5,
    ])
  })

  test("a count of zero is a bar of no height, not a hole", () => {
    const quiet = [sample(0), sample(20), sample(40), sample(55)]
    expect(sparkBars(quiet, (s) => s.queuedRuns, span)).toEqual([0, 0, 0, 0])
    expect(sparkBars([], (s) => s.queuedRuns, span)).toEqual([
      null,
      null,
      null,
      null,
    ])
  })
})

describe("uptimeLine", () => {
  const start = Date.UTC(2026, 10, 28, 12, 0)
  const span = {
    endMs: start + 60 * 60_000,
    windowMs: 60 * 60_000,
    gapMs: 7.5 * 60_000,
  }
  const minute = (n: number) => start + n * 60_000
  const each5 = (from: number, to: number) =>
    Array.from({ length: (to - from) / 5 + 1 }, (_, i) => sample(from + i * 5))
  const longAgo = start - 9 * 86_400_000

  test("no stop is one flat line in the middle", () => {
    expect(uptimeLine(each5(0, 60), { ...span, startedAtMs: longAgo })).toBe(
      "M0.0 20L100.0 20"
    )
  })

  test("the line drops from the last sample to the start of the service", () => {
    const samples = [...each5(0, 10), ...each5(40, 60)]
    expect(uptimeLine(samples, { ...span, startedAtMs: minute(38) })).toBe(
      "M0.0 8L16.7 8L19.7 32L60.3 32L63.3 8L100.0 8"
    )
    // With no start in the window, the gap in the samples is the stop.
    expect(uptimeLine(samples, { ...span, startedAtMs: longAgo })).toBe(
      "M0.0 8L16.7 8L19.7 32L63.7 32L66.7 8L100.0 8"
    )
  })

  test("a restart with no hole in the samples still shows as a dip", () => {
    expect(uptimeLine(each5(0, 60), { ...span, startedAtMs: minute(32) })).toBe(
      "M0.0 8L47.7 8L50.7 32L52.7 32L55.7 8L100.0 8"
    )
  })

  test("a start after the last sample ends the stop", () => {
    expect(uptimeLine(each5(0, 30), { ...span, startedAtMs: minute(50) })).toBe(
      "M0.0 8L50.0 8L53.0 32L80.3 32L83.3 8L100.0 8"
    )
  })

  test("the time before the first start has no line", () => {
    expect(
      uptimeLine(each5(30, 60), { ...span, startedAtMs: minute(28) })
    ).toBe("M46.7 20L100.0 20")
    expect(uptimeLine([], { ...span, startedAtMs: minute(45) })).toBe(
      "M75.0 20L100.0 20"
    )
  })

  test("no sample and no start in the window give no line", () => {
    expect(uptimeLine([], { ...span, startedAtMs: longAgo })).toBe("")
  })
})
