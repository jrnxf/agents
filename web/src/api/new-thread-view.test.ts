import { describe, expect, test } from "bun:test"

import {
  type FootFaces,
  type FootKey,
  keptFootFaces,
  upcomingAt,
} from "@/api/new-thread-view"

const faces: FootFaces = {
  agent: "ask-agent",
  repository: { kind: "none" },
  model: "Haiku 5.5",
  effort: { fixed: false, label: "Medium" },
}
const plain: FootKey = { url: null, agent: null, model: null, effort: null }

// The risk: the skeleton of the new thread page draws the pickers of an
// older visit, and they jump to other names and widths when the composer
// shows.
describe("keptFootFaces", () => {
  test("faces kept before a start on another model do not draw after it", () => {
    const before = { ...plain, agent: "ask-agent" }
    const kept = { key: before, faces }
    expect(keptFootFaces(kept, before, undefined)).toEqual(faces)
    // The start on the same agent set "Last used" to Sonnet 5.5 at High.
    const after = { ...before, model: "claude-sonnet-5-5", effort: "high" }
    expect(keptFootFaces(kept, after, undefined)).toBeNull()
  })

  test("faces kept on a visit with an agent in the URL do not draw on a plain visit", () => {
    const kept = {
      key: { ...plain, url: "echo" },
      faces: { ...faces, agent: "echo" },
    }
    expect(keptFootFaces(kept, { ...plain, url: "echo" }, undefined)).toEqual(
      kept.faces,
    )
    expect(keptFootFaces(kept, plain, undefined)).toBeNull()
  })
})

// The bug: the saved run-now row draws a past time on the next day. The row
// saved the slot of a daily schedule yesterday, and the skeleton of today
// must draw the slot after it, in the zone of the schedule.
describe("upcomingAt", () => {
  test("the saved run-now row draws a past time on the next day", () => {
    const next = {
      // Sat 26 Dec 2026 07:00 in Berlin (UTC+1), saved on Friday evening.
      at: Date.parse("2026-12-26T06:00:00Z"),
      schedules: [{ cron: "0 7 * * *", timeZone: "Europe/Berlin" }],
    }
    const friday = Date.parse("2026-12-25T19:00:00Z")
    const saturday = Date.parse("2026-12-26T08:50:00Z")
    expect(upcomingAt(next, friday)).toBe(next.at)
    expect(upcomingAt(next, saturday)).toBe(Date.parse("2026-12-27T06:00:00Z"))
  })
})
