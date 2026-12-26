// The delivery line of a message that this device sent through the mailbox
// of the hub (thread screens spec 5.10, issue 07). The line follows the
// command: at the hub, sent down the line, taken by the Mac, or refused.
// Only the device that sent the command knows its id, so only that device
// follows it through each state. Each other device sees a waiting command
// in the `mailbox` of the state, with the device that sent it and its age
// (hub copy spec 5.8, issue 08). Pure, so `bun test` covers it.
import {
  mailboxCommandSchema,
  threadOwnerSchema,
  isDeviceFrom,
  type MailboxCommand,
  type MessageFrom,
  type ThreadOwner,
  type QueuedDraft,
  type Refusal,
} from "../protocol"
import { shortAge } from "./threads/band"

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
 * - waiting: at the hub. "Take back" sends the `DELETE` of the mailbox.
 * - sent: the hub sent it, or the runner accepted it. No "Take back": the
 *   hub refuses to take back a command that it sent (`mailbox_sent`).
 * - taken: in the queue or in the conversation, with the time.
 * - refused: the runner refused it. "Remove" sends the `DELETE` too.
 */
export type Delivery = (
  | {
      kind: "waiting"
      text: string
      /**
       * When the hub took the command, on its clock, for the age:
       * "Waiting for Studio Mac · 3h" (hub copy spec 5.8). Null when no
       * frame lists the command yet.
       */
      since: number | null
    }
  | { kind: "sent"; text: string }
  | { kind: "taken"; text: string; at: number | null }
  | { kind: "refused"; text: string; reason: Refusal }
) & {
  /** "From your phone": the device that sent the command, when known. */
  from?: string
}

/**
 * The name of the runner in the line when the hub gives none (hub copy spec
 * 5.12): "the Mac", as the place pill says.
 */
const defaultName = "the Mac"

/**
 * The name of the runner of a thread, from `owner.name` of the state of the
 * hub (hub copy spec 5.12), such as "Studio Mac". Null when the hub gives
 * none: the line then says "the Mac".
 */
export function runnerNameOf(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null
  const parsed = threadOwnerSchema.safeParse(
    (state as { owner?: unknown }).owner,
  )
  return parsed.success ? ownerNameOf(parsed.data) : null
}

/**
 * The name of a runner as the hub gives it, trimmed. Null for none or a
 * blank name, so the line says "the Mac" and never "Taken by ".
 */
export function ownerNameOf(owner: ThreadOwner | undefined): string | null {
  const name = owner?.name?.trim()
  return name === undefined || name === "" ? null : name
}

/**
 * "From your phone", or "From <device name>", for a message or a command
 * that a device sent through the hub (hub copy spec 6.1.4). Null for any
 * other sender: the Mac itself, a thread or the watch of a pull request.
 */
export function fromDeviceText(from: MessageFrom | undefined): string | null {
  if (from === undefined || !isDeviceFrom(from)) return null
  if (from.client === "phone-app") return "From your phone"
  const name = from.name.trim()
  return name === "" ? "From another device" : `From ${name}`
}

/**
 * The text of a delivery line at a time on the clock of the hub: the device,
 * the line, and the age of a waiting command ("Waiting for Studio Mac · 3h").
 * The time of a taken command is not part of it: the screen sets it apart.
 */
export function deliveryText(delivery: Delivery, now: number): string {
  const age =
    delivery.kind === "waiting" && delivery.since !== null
      ? shortAge(now - delivery.since)
      : null
  return [delivery.from ?? null, delivery.text, age]
    .filter((part): part is string => part !== null)
    .join(" · ")
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export type DeliveryInput = {
  /** The `mailbox` of the latest `session` frame. */
  mailbox: readonly MailboxCommand[]
  /** The `queued` of the latest `session` frame. */
  queued: readonly QueuedDraft[]
  entries: readonly ThreadEntry[]
  /** The name of the runner (`runnerNameOf`), or null for "the Mac". */
  name?: string | null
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
  const MAC = input.name ?? defaultName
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
      return { kind: "waiting", text: `Waiting for ${MAC}`, since: held.at }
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

/** A message of another device that waits in the mailbox of the hub. */
export type OtherWaiting = {
  /** The command id: "Take back" sends the `DELETE` of the mailbox by it. */
  command: string
  text: string
  delivery: Delivery
}

/**
 * The messages that another device sent and that wait in the mailbox of the
 * hub (hub copy spec 5.8): the screen shows each one as pending, with "From
 * your phone", its age and "Take back". A command of this device has its own
 * line (`deliveryOf`), so it is left out: `own` holds the ids of the commands
 * that this device kept and of those on their way. A frame can list a
 * command before the answer of its send comes back, so the kept ids alone
 * miss it.
 */
export function otherWaitingOf(
  mailbox: readonly MailboxCommand[],
  own: ReadonlySet<string>,
  name: string | null,
): OtherWaiting[] {
  return mailbox.flatMap((held): OtherWaiting[] => {
    const { command } = held
    if (held.state !== "waiting" || command.type !== "message.send") return []
    if (own.has(command.id)) return []
    const from = fromDeviceText(command.from)
    return [
      {
        command: command.id,
        text: command.draft.text,
        delivery: {
          kind: "waiting",
          text: `Waiting for ${name ?? defaultName}`,
          since: held.at,
          ...(from === null ? {} : { from }),
        },
      },
    ]
  })
}
