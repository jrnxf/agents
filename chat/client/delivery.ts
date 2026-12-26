// The delivery line of a message that this device sent through the mailbox
// of the hub (thread screens spec 5.10, issue 07). The line follows the
// command: at the hub, sent down the line, taken by the Mac, or refused.
// Only the device that sent the command knows its id, so only that device
// shows the line (spec 5.14). Pure, so `bun test` covers it.
import {
  deviceFromSchema,
  mailboxCommandSchema,
  type Draft,
  type MailboxCommand,
  type QueuedDraft,
  type Refusal,
} from "../protocol"

import type { ThreadEntry } from "./thread-log"

/**
 * A `message.send` that this device sent to the hub, as it keeps it in
 * local storage, so the line survives a reload.
 */
export type SentCommand = {
  /** The command id: the mailbox lists the command by it. */
  command: string
  /** The draft id: the `user.message` and the queue name the draft by it. */
  draft: string
  /**
   * The mailbox of a `session` frame has listed the command. A command that
   * was listed and then left the mailbox with no `DELETE` of this device
   * was accepted. One that was never listed waits still: the hub answered
   * the send with `waiting`, and no frame shows it yet.
   */
  listed: boolean
  /**
   * When a `session` frame first listed the draft in `queued`, for the
   * time of a message that the queue took. Unset until then.
   */
  queuedAt?: number
}

/**
 * The line under the message.
 * - waiting: at the hub, since `since` (ms on the clock of this device, null
 *   when no frame lists it yet). "Take back" sends the `DELETE` of the
 *   mailbox.
 * - sent: the hub sent it, or the runner accepted it. No "Take back": the
 *   hub refuses to take back a command that it sent (`mailbox_sent`).
 * - taken: in the queue or in the conversation, with the time.
 * - refused: the runner refused it. "Remove" sends the `DELETE` too.
 */
export type Delivery =
  | { kind: "waiting"; text: string; since: number | null }
  | { kind: "sent"; text: string }
  | { kind: "taken"; text: string; at: number | null }
  | { kind: "refused"; text: string; reason: Refusal }

/**
 * The name of the runner in the line. Through the hub it is a gap (spec
 * 5.14), so the line says "the Mac", as the place pill does.
 */
const MAC = "the Mac"

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export type DeliveryInput = {
  /** The `mailbox` of the latest `session` frame. */
  mailbox: readonly MailboxCommand[]
  /** The `queued` of the latest `session` frame. */
  queued: readonly QueuedDraft[]
  entries: readonly ThreadEntry[]
  /**
   * The clock of the hub minus the clock of this device, in ms, for the
   * age of a waiting command. 0 when unknown.
   */
  clockOffsetMs?: number
}

/** The `user.message` of a draft, by its draft id. */
function messageOf(
  entries: readonly ThreadEntry[],
  draft: string,
): ThreadEntry | undefined {
  return entries.find(
    ({ event }) =>
      event.type === "user.message" &&
      (event as { draftId?: unknown }).draftId === draft,
  )
}

/** The delivery line of a command that this device sent. */
export function deliveryOf(sent: SentCommand, input: DeliveryInput): Delivery {
  const message = messageOf(input.entries, sent.draft)
  if (message !== undefined) {
    return { kind: "taken", text: `Taken by ${MAC}`, at: message.at }
  }
  if (input.queued.some((q) => q.draftId === sent.draft)) {
    return {
      kind: "taken",
      text: `Taken by ${MAC}`,
      at: sent.queuedAt ?? null,
    }
  }
  const held = input.mailbox.find((m) => m.command.id === sent.command)
  if (held === undefined) {
    // Never listed: the hub holds it, and no frame shows it yet. Listed and
    // gone with no `DELETE` of this device: the runner accepted it, and the
    // line stays "Sent" until the queue or the conversation shows it.
    // A refused command that the hub deleted past the newest 1,000 refused
    // commands of its runner (hub copy spec 5.8) shows "Sent" too: this
    // device cannot tell it from an accepted one.
    return sent.listed
      ? { kind: "sent", text: `Sent to ${MAC}` }
      : { kind: "waiting", text: `Waiting for ${MAC}`, since: null }
  }
  switch (held.state) {
    case "waiting":
      return {
        kind: "waiting",
        text: `Waiting for ${MAC}`,
        since: held.at - (input.clockOffsetMs ?? 0),
      }
    case "sent":
      return { kind: "sent", text: `Sent to ${MAC}` }
    case "refused":
      return {
        kind: "refused",
        text: `${capital(MAC)} refused it: ${held.reason.message}`,
        reason: held.reason,
      }
  }
}

/**
 * The `mailbox` of a `session` frame: a hub adds it to the state (protocol
 * 5.3). A runner leaves it out, and an entry that does not parse is left
 * out too.
 */
export function mailboxOf(state: unknown): MailboxCommand[] {
  if (typeof state !== "object" || state === null) return []
  const list = (state as { mailbox?: unknown }).mailbox
  if (!Array.isArray(list)) return []
  return list.flatMap((item) => {
    const parsed = mailboxCommandSchema.safeParse(item)
    return parsed.success ? [parsed.data as MailboxCommand] : []
  })
}

/** The name of a device that sent a message with no name of its own. */
const NO_NAME = "your phone"

/**
 * The name of the device of the owner that sent a message or a command
 * (`from` of the `device` kind, hub copy spec 6.1.4), or null when no
 * device of the owner sent it: the Mac, a thread or the watch.
 */
export function deviceOf(message: { from?: unknown }): string | null {
  const parsed = deviceFromSchema.safeParse(message.from)
  if (!parsed.success) return null
  const name = parsed.data.name.trim()
  return name === "" ? NO_NAME : name
}

/** "From your phone": the line of a message of another device. */
export function fromLine(device: string): string {
  return `From ${device}`
}

/**
 * A message that waits in the mailbox and that another device sent (hub
 * copy spec 5.8): this device shows it as pending, with "Take back".
 */
export type WaitingMessage = {
  /** The command id, for the `DELETE` of the mailbox. */
  command: string
  draft: Draft
  /** "From your phone". */
  from: string
  delivery: Extract<Delivery, { kind: "waiting" }>
}

/**
 * The waiting messages of the mailbox that no command of this device sent,
 * in the order of the mailbox. A sent or refused command is the Mac's or
 * its sender's to settle, so it shows none.
 */
export function othersWaiting(
  mailbox: readonly MailboxCommand[],
  sent: readonly SentCommand[],
  clockOffsetMs = 0,
): WaitingMessage[] {
  const own = new Set(sent.map((one) => one.command))
  return mailbox.flatMap((held) => {
    const { command } = held
    if (held.state !== "waiting" || own.has(command.id)) return []
    if (command.type !== "message.send") return []
    return [
      {
        command: command.id,
        draft: command.draft,
        from: fromLine(deviceOf(command) ?? NO_NAME),
        delivery: {
          kind: "waiting",
          text: `Waiting for ${MAC}`,
          since: held.at - clockOffsetMs,
        },
      },
    ]
  })
}
