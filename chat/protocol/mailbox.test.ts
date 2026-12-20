import { expect, test } from "bun:test"

import {
  type Mailbox,
  MAILBOX_REFUSAL,
  type MailboxEvent,
  moveMailbox,
  waitingFor,
} from "./mailbox"

import type { Command } from "./commands"

const thread = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b"
const runner = "mac"

function message(id: string, text: string): Command {
  return {
    id,
    thread,
    type: "message.send",
    draft: { id: `draft-${text}`, text },
    how: "auto",
  }
}

const first = message("0b7e9f2a-1c3d-4e5f-9a8b-7c6d5e4f3a2b", "first")
const second = message("1c8f0a3b-2d4e-4f60-8b9c-8d7e6f5a4b3c", "second")

// The hub side: each event must move the mailbox.
function play(mailbox: Mailbox, ...events: MailboxEvent[]): Mailbox {
  return events.reduce((box, event) => {
    const move = moveMailbox(box, event)
    if (move.kind === "refused") throw new Error(move.reason.message)
    return move.mailbox
  }, mailbox)
}

// Bug: the phone shows a message as sent, the line drops before the Mac
// takes it, and the message never arrives.
test("a command sent before a drop is lost", () => {
  let box = play(
    [],
    { type: "store", command: first, runner, at: 1 },
    { type: "store", command: second, runner, at: 2 },
    { type: "send", command: first.id },
    { type: "drop", runner },
  )
  // It waits again in its place, before the command that came after it.
  expect(waitingFor(box, runner).map((c) => c.id)).toEqual([
    first.id,
    second.id,
  ])

  box = play(box, { type: "send", command: first.id })
  // Sent again once: a second send of it is refused.
  expect(moveMailbox(box, { type: "send", command: first.id }).kind).toBe(
    "refused",
  )

  box = play(box, {
    type: "receipt",
    receipt: { command: first.id, state: "accepted" },
  })
  expect(box.map((h) => [h.command.id, h.state])).toEqual([
    [second.id, "waiting"],
  ])
})

// Bug: the owner takes back a message on the phone after the hub sent it,
// the phone shows it as gone, and the Mac runs it anyway.
test("a command taken back after the send runs anyway", () => {
  const box = play(
    [],
    { type: "store", command: first, runner, at: 1 },
    { type: "send", command: first.id },
  )
  const move = moveMailbox(box, { type: "take_back", command: first.id })
  expect(move.kind).toBe("refused")
  if (move.kind === "refused")
    expect(move.reason.code).toBe(MAILBOX_REFUSAL.sent)
  expect(move.mailbox.map((h) => [h.command.id, h.state])).toEqual([
    [first.id, "sent"],
  ])
})
