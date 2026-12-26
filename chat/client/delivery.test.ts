// The delivery line of a message that this device sent through the mailbox
// of the hub (thread screens spec 5.10, issue 07). The name is the one of
// the issue: the table of the line, from the hub to the Mac.
import { expect, test } from "bun:test"

import { deliveryOf, type SentCommand } from "./delivery"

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
  // At the hub: "Waiting for the Mac", which "Take back" can take back,
  // with its age on the clock of this device.
  expect(
    deliveryOf(sent, { ...none, mailbox: held("waiting"), clockOffsetMs: -4 }),
  ).toEqual({ kind: "waiting", text: "Waiting for the Mac", since: 5 })
  // The hub answered `waiting`, and no frame lists it yet: it waits still.
  expect(deliveryOf({ ...sent, listed: false }, none).kind).toBe("waiting")
  // Sent down the line: no "Take back", as the hub refuses it.
  expect(deliveryOf(sent, { ...none, mailbox: held("sent") }).kind).toBe("sent")
  // Sent, then gone with no `DELETE` of this device: the runner accepted
  // it. "Sent" stays until the queue or the conversation shows it.
  expect(deliveryOf({ ...sent, handed: true }, none).kind).toBe("sent")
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

// Bug: another device took back a message of this device, and this device
// showed "Sent to the Mac" for good, with its text lost.
test("a message that another device took back does not show as sent", () => {
  const none = { mailbox: [], queued: [], entries: [] }
  // Listed as waiting, then gone: only a take back removes a waiting
  // command, as the hub sends a command before the runner accepts it.
  expect(deliveryOf(sent, none).kind).toBe("taken_back")
  // The runner took it after all: the conversation shows it.
  expect(deliveryOf(sent, { ...none, entries: [message] }).kind).toBe("taken")
})
