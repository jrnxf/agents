import { describe, expect, test } from "bun:test"
import type { ApiMissedSlot, ApiSchedule } from "@platform/http/api-types"

import { missedRows, scheduleRows, unscheduledWords } from "./schedule-view"

// The labels are in the zone of the browser, so the tests build each time
// from local fields. They pass in every zone.
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).getTime()
const iso = (ms: number) => new Date(ms).toISOString()

// Friday 27 November 2026, 14:22.
const now = at(27, 14, 22)

function schedule(over: Partial<ApiSchedule> = {}): ApiSchedule {
  const next = { at: iso(at(27, 16, 55)), key: "2026-11-27T16:55[Etc/UTC]" }
  return {
    id: "digest-s0",
    agentId: "digest",
    cron: "55 16 * * *",
    timeZone: "Etc/UTC",
    words: "Every day at 16:55 UTC",
    catchUp: "1h",
    catchUpMs: 3_600_000,
    paused: false,
    next: { ...next, skipped: false },
    nextRun: next,
    ...over,
  }
}

describe("scheduleRows", () => {
  test("sort by the next slot, and say the wait and the time", () => {
    const later = schedule({
      id: "b-s0",
      agentId: "b",
      nextRun: { at: iso(at(28, 7)), key: "k2" },
    })
    const rows = scheduleRows([later, schedule()], now)
    expect(rows.map((row) => row.id)).toEqual(["digest-s0", "b-s0"])
    expect(rows[0]).toMatchObject({
      countdown: "in 2h 33m",
      when: "16:55",
      words: "Every day at 16:55 UTC",
      cron: "55 16 * * *",
      paused: false,
      skipped: false,
    })
    expect(rows[1]?.when).toBe("Sat 07:00")
  })

  test("a paused schedule goes last and has no wait", () => {
    const paused = schedule({
      id: "p-s0",
      agentId: "p",
      paused: true,
      nextRun: null,
    })
    const rows = scheduleRows([paused, schedule()], now)
    expect(rows.map((row) => row.id)).toEqual(["digest-s0", "p-s0"])
    expect(rows[1]).toMatchObject({
      countdown: "Paused",
      when: "",
      paused: true,
    })
  })

  test("a skipped slot shows the next slot that runs, with a note", () => {
    const skipped = schedule({
      next: {
        at: iso(at(27, 16, 55)),
        key: "k1",
        skipped: true,
      },
      nextRun: { at: iso(at(28, 16, 55)), key: "k2" },
    })
    const [row] = scheduleRows([skipped], now)
    expect(row).toMatchObject({
      countdown: "in 1d 2h",
      when: "Sat 16:55",
      skipped: true,
    })
    expect(row?.skipNote).toBe("Skipped the slot of 16:55")
  })
})

describe("missedRows", () => {
  const notRun: ApiMissedSlot = {
    kind: "not_run",
    agentId: "digest",
    slotCount: 1,
    firstSlot: "2026-11-26T07:00[Etc/UTC]",
    lastSlot: "2026-11-26T07:00[Etc/UTC]",
    downFrom: iso(at(26, 6, 5)),
    downTo: iso(at(26, 7, 25)),
  }
  const late: ApiMissedSlot = {
    kind: "ran_late",
    agentId: "echo",
    slot: "2026-11-27T07:00[Etc/UTC]",
    slotAt: iso(at(27, 7)),
    runId: "r1",
    runNumber: 27,
    startedAt: iso(at(27, 7, 26)),
  }

  test("a slot that did not run says the stop of the service", () => {
    const [row] = missedRows([notRun], now)
    expect(row).toMatchObject({
      kind: "not_run",
      agentId: "digest",
      slot: "Thu 07:00",
      title: "No run",
      note: "The service was down from 06:05 to 07:25.",
    })
  })

  test("many slots give a count and the first and last", () => {
    const [row] = missedRows(
      [
        {
          ...notRun,
          slotCount: 3,
          lastSlot: "2026-11-26T09:00[Etc/UTC]",
        },
      ],
      now
    )
    expect(row?.slot).toBe("Thu 07:00")
    expect(row?.title).toBe("No run for 3 slots, until Thu 09:00")
  })

  test("a slot that ran late links to its run", () => {
    const [row] = missedRows([late], now)
    expect(row).toMatchObject({
      kind: "ran_late",
      runId: "r1",
      runNumber: 27,
      slot: "07:00",
      title: "Ran at restart, 07:26",
      note: "The run started 26 min late.",
    })
  })

  test("a run over an hour late says the hours", () => {
    const [row] = missedRows([{ ...late, startedAt: iso(at(27, 8, 5)) }], now)
    expect(row?.title).toBe("Ran at restart, 08:05")
    expect(row?.note).toBe("The run started 1 h 05 min late.")
  })
})

describe("unscheduledWords", () => {
  test("names each way the agent starts", () => {
    expect(unscheduledWords(["manual"])).toBe("It starts by hand only.")
    expect(unscheduledWords(["webhook"])).toBe("It starts by webhook only.")
    expect(unscheduledWords(["manual", "webhook"])).toBe(
      "It starts by hand or by webhook."
    )
    expect(unscheduledWords([])).toBe("It has no trigger.")
  })
})
