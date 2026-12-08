import { describe, expect, test } from "bun:test"

import {
  SessionGoneError,
  type Cursor,
  type SessionFrame,
  type SessionEvent,
  type SessionInfo,
  type SessionSource,
  type StoredEvent,
} from "../protocol"
import {
  follow,
  initialSessionView,
  reduceSessionView,
  segmentOf,
  type SessionAction,
  type SessionView,
} from "./session-stream"

function event(cursor: string, data: StoredEvent | SessionEvent) {
  return {
    type: "frame",
    frame: { type: "event", cursor, event: data },
  } as const
}

function frame(data: SessionFrame): SessionAction {
  return { type: "frame", frame: data }
}

function play(actions: SessionAction[], from = initialSessionView()) {
  return actions.reduce(reduceSessionView, from)
}

function textOf(view: SessionView, step: number): string | undefined {
  return segmentOf(view, "")?.view.steps.find((s) => s.step === step)?.text
}

const runStart: StoredEvent = {
  seq: 1,
  type: "run.start",
  model: "claude-haiku-5-5",
  tools: [],
  sessionId: "session-1",
  resumed: false,
}

const textStart: StoredEvent = {
  seq: 2,
  type: "step.start",
  step: 1,
  kind: "text",
}

const idle: SessionInfo = {
  state: "idle",
  can: { send: false, cancel: false, approvals: false, attachments: false },
  options: [],
  queued: [],
}

describe("reduceSessionView", () => {
  // Bug: after a reload in the middle of a reply, the reply shows its start
  // two times, or loses it.
  test("a join in the middle of a block shows the partial text once, then the live text", () => {
    const view = play([
      event("1", runStart),
      event("2", textStart),
      frame({ type: "delta", kind: "text", step: 1, text: "Hel" }),
      frame({
        type: "snapshot",
        open: {
          block: { step: 1, kind: "text", text: "Hello " },
          toolOutputs: [],
        },
      }),
      frame({ type: "live" }),
      frame({ type: "delta", kind: "text", step: 1, text: "world" }),
    ])
    expect(textOf(view, 1)).toBe("Hello world")
    expect(view.cursor).toBe("2")
    expect(segmentOf(view, "")?.replayed).toBe(true)
  })

  // Bug: a sent message shows two times, as sending and in the transcript.
  test("a message of the stream takes its sent draft away, by id or else by text", () => {
    const sent = play([
      { type: "sent", draft: { id: "d1", text: "same" } },
      { type: "sent", draft: { id: "d2", text: "same" } },
      { type: "sent", draft: { id: "d3", text: "other" } },
    ])
    const byId = play(
      [event("5", { type: "user.message", text: "same", draftId: "d2" })],
      sent,
    )
    expect(byId.sending.map((draft) => draft.id)).toEqual(["d1", "d3"])

    const byText = play(
      [
        frame({
          type: "session",
          ...idle,
          queued: [{ id: "q1", text: "other" }],
        }),
      ],
      sent,
    )
    expect(byText.sending.map((draft) => draft.id)).toEqual(["d1", "d2"])
  })

  // Bug: after the host rewrites the history, the page shows the old steps
  // under the new ones.
  test("a reset clears the history and keeps the drafts that wait", () => {
    const view = play([
      { type: "sent", draft: { id: "d1", text: "hi" } },
      event("1", runStart),
      event("2", textStart),
      frame({ type: "reset" }),
    ])
    expect(view.segments).toEqual([])
    expect(view.cursor).toBeNull()
    expect(view.sending.map((draft) => draft.id)).toEqual(["d1"])
  })
})

describe("follow", () => {
  // Bug: after a dropped connection, the page gets events two times or
  // misses some, because a delta moved its place.
  test("subscribes again from the cursor of the last event, not of a delta", async () => {
    const calls: (Cursor | null)[] = []
    const controller = new AbortController()
    const source: SessionSource = {
      async *subscribe(from) {
        calls.push(from)
        if (calls.length === 1) {
          yield { type: "event", cursor: "1", event: runStart }
          yield { type: "delta", kind: "text", step: 1, text: "Hi" }
          return
        }
        throw new SessionGoneError()
      },
    }
    const frames: SessionFrame[] = []
    const connections: string[] = []
    await follow(source, controller.signal, {
      frame: (item) => frames.push(item),
      connection: (state) => connections.push(state),
    })
    expect(calls).toEqual([null, "1"])
    expect(frames).toHaveLength(2)
    expect(connections.at(-1)).toBe("not_found")
  })
})
