import { expect, test } from "bun:test"

import { reminderRows } from "./reminder-view"

import type { ApiReminder } from "@platform/http/api-types"

// The labels are in the zone of the browser, so the tests build each time
// from local fields. They pass in every zone.
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).getTime()
const iso = (ms: number) => new Date(ms).toISOString()

// Saturday 12 December 2026, 14:22.
const now = at(12, 14, 22)

function reminder(over: Partial<ApiReminder>): ApiReminder {
  return {
    id: "r1",
    kind: "wake",
    fireAt: iso(at(14, 9)),
    text: "Check PR #12",
    url: null,
    agentId: "pr-agent",
    input: { pr: 12 },
    note: null,
    repository: null,
    createdByRunId: "run-a",
    from: { runId: "run-a", number: 482 },
    status: "pending",
    failure: null,
    firedRunId: null,
    createdAt: iso(at(12, 9)),
    firedAt: null,
    ...over,
  }
}

// The bugs: a due wake reads "in under 1m" for hours while the service is
// down, a fired or cancelled reminder clutters the list, and a reminder of
// a deleted run links to nothing.
test("the rows say the wait, keep only what needs the owner, and link run A", () => {
  const { pending, ended } = reminderRows(
    [
      reminder({ id: "wake" }),
      reminder({
        id: "push",
        kind: "push",
        fireAt: iso(at(12, 14, 40)),
        agentId: null,
        createdByRunId: null,
        from: "owner",
      }),
      reminder({ id: "due", fireAt: iso(at(12, 11)) }),
      // Run A is gone: the service sends its id with no number.
      reminder({
        id: "missed",
        status: "missed",
        fireAt: iso(at(10, 7)),
        failure: "It was due 2d ago, past the catch-up window of 12h.",
        from: "gone",
      }),
      reminder({ id: "failed", status: "failed", failure: null }),
      reminder({ id: "fired", status: "fired" }),
      reminder({ id: "cancelled", status: "cancelled" }),
    ],
    now,
  )

  expect(
    pending.map(({ id, countdown, when, kindWords, from }) => ({
      id,
      countdown,
      when,
      kindWords,
      from,
    })),
  ).toEqual([
    {
      id: "wake",
      countdown: "in 1d 18h",
      when: "Mon 09:00",
      kindWords: "Wake",
      from: { runId: "run-a", number: 482 },
    },
    {
      id: "push",
      countdown: "in 18m",
      when: "14:40",
      kindWords: "Push to your phone",
      from: "owner",
    },
    {
      id: "due",
      countdown: "Due now",
      when: "11:00",
      kindWords: "Wake",
      from: { runId: "run-a", number: 482 },
    },
  ])
  expect(
    ended.map(({ id, label, when, reason, from }) => ({
      id,
      label,
      when,
      reason,
      from,
    })),
  ).toEqual([
    {
      id: "missed",
      label: "Missed",
      when: "Thu 07:00",
      reason: "It was due 2d ago, past the catch-up window of 12h.",
      from: "gone",
    },
    {
      id: "failed",
      label: "Failed",
      when: "Mon 09:00",
      reason: "The service stored no reason.",
      from: { runId: "run-a", number: 482 },
    },
  ])
})
