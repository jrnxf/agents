import { type ThreadEntry, type ThreadLog } from "@jrnxf/agents/chat/client"
import { sessionEventSchema } from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { bubbleNotes, NoteList } from "./note-list"
import { ThreadLogContext } from "@/components/thread/thread-log-context"

// A log as the stream gives it: an answer in turn 1, then a message with
// three notes. The answer of seq 1 is out of the loaded range.
const message = sessionEventSchema.parse({
  type: "user.message",
  text: "Look at these",
  notes: [
    {
      id: "a",
      text: "Why this?",
      on: {
        kind: "text",
        seq: 2,
        start: 0,
        end: 9,
        quote: "The queue",
        prefix: "",
        suffix: " writes",
      },
    },
    {
      id: "b",
      text: "",
      on: {
        kind: "text",
        seq: 1,
        start: 4,
        end: 30,
        quote: "an older answer, long gone",
        prefix: "",
        suffix: "",
      },
    },
    {
      id: "c",
      text: "Round the corner",
      on: { kind: "shape", quote: "the red box", points: [1, 2, 3] },
    },
  ],
})

const entries: ThreadEntry[] = [
  {
    seq: 2,
    at: null,
    turn: "t1",
    event: { type: "step.end", step: 1, text: "The queue writes it." },
  } as ThreadEntry,
  { seq: 3, at: null, turn: "t2", event: message },
]

describe("the notes of the bubble", () => {
  test("a note with an unknown anchor kind shows its comment and its copy", () => {
    const log = { entries } as unknown as ThreadLog
    const html = renderToStaticMarkup(
      <ThreadLogContext value={log}>
        <NoteList
          notes={message.type === "user.message" ? (message.notes ?? []) : []}
        />
      </ThreadLogContext>,
    )
    expect(html).toContain("Round the corner")
    expect(html).toContain("the red box")
    expect(html).toContain(">shape<")
  })

  test("a note whose target is gone keeps its copy, and only a shown target can be clicked", () => {
    const notes = message.type === "user.message" ? (message.notes ?? []) : []
    const rows = bubbleNotes(notes, entries)
    expect(
      rows.map((r) => [r.number, r.place, r.copy, r.target !== null]),
    ).toEqual([
      [1, "Answer, turn 1", "The queue", true],
      [2, "Earlier message", "an older answer, long gone", false],
      [3, "shape", "the red box", false],
    ])
  })
})
