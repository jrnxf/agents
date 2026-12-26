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
   * A frame listed the command as sent or refused, or the hub refused a
   * take back as sent: it left the waiting state on the hub. Only a sent
   * command can be accepted, and only a waiting one can be taken back, so a
   * listed command that leaves the mailbox before this is set was taken
   * back by another device.
   */
  handed?: boolean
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
 * - taken_back: another device of the owner took it back from the hub.
 *   The draft is still on this device, to send again or to edit.
 */
export type Delivery =
  | { kind: "waiting"; text: string; since: number | null }
  | { kind: "sent"; text: string }
  | { kind: "taken"; text: string; at: number | null }
  | { kind: "refused"; text: string; reason: Refusal }
  | { kind: "taken_back"; text: string }

/**
 * The name of the runner in the line. Through the hub it is a gap (spec
 * 5.14), so the line says "the Mac", as the place pill does.
 */
const MAC = "the Mac"

/** The line of a message that another device took back from the hub. */
export const TAKEN_BACK = "Taken back on another device"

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
    // Never listed: the hub holds it, and no frame shows it yet.
    if (!sent.listed) {
      return { kind: "waiting", text: `Waiting for ${MAC}`, since: null }
    }
    // Listed as waiting only, and gone with no `DELETE` of this device: the
    // hub takes back only a waiting command, and sends a command before the
    // runner accepts it. So another device took it back.
    if (sent.handed !== true) {
      return { kind: "taken_back", text: TAKEN_BACK }
    }
    // Sent and gone: the runner accepted it, and the line stays "Sent" until
    // the queue or the conversation shows it. A refused command that the
    // hub deleted past the newest 1,000 refused commands of its runner (hub
    // copy spec 5.8) shows "Sent" too: this device cannot tell it from an
    // accepted one.
    return { kind: "sent", text: `Sent to ${MAC}` }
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
  /**
   * "From your phone", or null for a sender that is no device of the
   * owner: the hub stamps the device on each command it stores, so none
   * is known.
   */
  from: string | null
  delivery: Extract<Delivery, { kind: "waiting" }>
}

/**
 * The waiting messages of the mailbox that no command of this device sent,
 * in the order of the mailbox. `own` holds the command ids of this device:
 * the kept ones, and the ones on their way. The hub lists a command before
 * it answers the POST of its sender, so the kept ones alone show a message
 * of this device twice. A sent or refused command is the Mac's or
 * its sender's to settle, so it shows none.
 */
export function othersWaiting(
  mailbox: readonly MailboxCommand[],
  own: ReadonlySet<string>,
  clockOffsetMs = 0,
): WaitingMessage[] {
  return mailbox.flatMap((held) => {
    const { command } = held
    if (held.state !== "waiting" || own.has(command.id)) return []
    if (command.type !== "message.send") return []
    const device = deviceOf(command)
    return [
      {
        command: command.id,
        draft: command.draft,
        from: device === null ? null : fromLine(device),
        delivery: {
          kind: "waiting",
          text: `Waiting for ${MAC}`,
          since: held.at - clockOffsetMs,
        },
      },
    ]
  })
}
