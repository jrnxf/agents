// The delivery line of a message that this device sent through the mailbox
// of the hub (thread screens spec 5.10, issue 07). The name is the one of
// the issue: the table of the line, from the hub to the Mac.
import { expect, test } from "bun:test"

import { deliveryOf, deliveryText, type SentCommand } from "./delivery"

import type { MailboxCommand } from "../protocol"
import type { ThreadEntry } from "./thread-log"

const sent: SentCommand = {
  command: "c0a8e1d2-5b3f-4a6c-9d7e-1f2a3b4c5d6e",
  draft: "draft-1",
  listed: true,
}

const command = {
  type: "message.send" as const,
  id: sent.command,
  thread: "8f1e2d3c-4b5a-4968-8776-655443322110",
  draft: { id: sent.draft, text: "Also check the race page." },
  how: "auto" as const,
}

function held(state: "waiting" | "sent" | "refused"): MailboxCommand[] {
  const base = { command, runner: "mac", at: 1 }
  return [
    state === "refused"
      ? {
          ...base,
          state,
          reason: {
            code: "thread_archived",
            message: "The thread is archived.",
          },
        }
      : { ...base, state },
  ]
}

const message: ThreadEntry = {
  seq: 4,
  at: 1_700_000_000_000,
  turn: "t",
  event: { type: "user.message", text: "Also check", draftId: sent.draft },
}

test("a message that waits for the Mac shows as sent", () => {
  const none = { mailbox: [], queued: [], entries: [] }
  // At the hub: "Waiting for the Mac", which "Take back" can take back.
  const waiting = deliveryOf(sent, { ...none, mailbox: held("waiting") })
  expect(waiting).toEqual({
    kind: "waiting",
    text: "Waiting for the Mac",
    since: 1,
  })
  // With the name of the runner and the age, which the spec fixes (hub copy
  // spec 5.8): "Waiting for Studio Mac · 3h".
  const named = deliveryOf(sent, {
    ...none,
    mailbox: held("waiting"),
    name: "Studio Mac",
  })
  expect(deliveryText(named, 1 + 3 * 3_600_000)).toBe(
    "Waiting for Studio Mac · 3h",
  )
  // The hub answered `waiting`, and no frame lists it yet: it waits still.
  expect(deliveryOf({ ...sent, listed: false }, none).kind).toBe("waiting")
  // Sent down the line: no "Take back", as the hub refuses it.
  expect(deliveryOf(sent, { ...none, mailbox: held("sent") }).kind).toBe("sent")
  // Left the mailbox with no `DELETE` of this device: the runner accepted
  // it. "Sent" stays until the queue or the conversation shows it.
  expect(deliveryOf(sent, none).kind).toBe("sent")
  // In the queue: taken, at the time the frame first listed it.
  expect(
    deliveryOf(
      { ...sent, queuedAt: 42 },
      {
        ...none,
        queued: [{ id: "q1", text: "Also check", draftId: sent.draft }],
      },
    ),
  ).toEqual({ kind: "taken", text: "Taken by the Mac", at: 42 })
  // In the conversation: taken, at the time of the `user.message`.
  expect(deliveryOf(sent, { ...none, entries: [message] })).toEqual({
    kind: "taken",
    text: "Taken by the Mac",
    at: message.at,
  })
  // Refused: the reason, which "Remove" clears with the `DELETE`.
  expect(deliveryOf(sent, { ...none, mailbox: held("refused") }).text).toBe(
    "The Mac refused it: The thread is archived.",
  )
})
