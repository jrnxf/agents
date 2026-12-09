import { expect, test } from "bun:test"

import { sessionItems } from "./items"
import {
  initialSessionView,
  reduceSessionView,
  segmentOf,
  type SessionAction,
} from "./session-stream"

import type { SessionEvent } from "../protocol"

function event(cursor: string, data: SessionEvent): SessionAction {
  return { type: "frame", frame: { type: "event", cursor, event: data } }
}

// A text step of a host with one log and no seq, from `at` for `ms`.
function textStep(n: number, at: number, ms: number): SessionAction[] {
  return [
    event(`${n}a`, {
      type: "step.start",
      step: n,
      kind: "text",
      loggedAt: at,
    } as SessionEvent),
    event(`${n}b`, {
      type: "step.end",
      step: n,
      kind: "text",
      status: "done",
      durationMs: ms,
      text: `Reply ${n}.`,
      loggedAt: at + ms,
    } as SessionEvent),
  ]
}

// Bug: in a chat with one log, the last turn before the next message of the
// owner counted the wait for that message (a 1.3 s turn showed 30.8 s).
test("a turn before a wait between two runs counts only its own time", () => {
  const view = [
    event("0", { type: "user.message", text: "Hi." }),
    ...textStep(1, 1_000, 1_300),
    event("1c", { type: "user.message", text: "Again." }),
    ...textStep(2, 31_000, 1_400),
  ].reduce(reduceSessionView, initialSessionView())
  const segment = segmentOf(view, "")
  if (segment === undefined) throw new Error("no segment")

  const items = sessionItems({ segment, live: false, now: 40_000 })
  expect(
    items.map((item) =>
      "turn" in item
        ? `turn ${String(item.turn.durationMs)}`
        : `${item.type} ${"text" in item ? item.text : ""}`,
    ),
  ).toEqual(["user Hi.", "turn 1300", "user Again.", "turn 1400"])
})
