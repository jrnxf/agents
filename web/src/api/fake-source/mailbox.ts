// The mailbox of a hub (protocol 5.5 and 5.6), for the threads of a Mac that
// sleeps: a command to such a thread waits in the mailbox, and the answer is
// `waiting`, not a receipt. The state of the thread lists the mailbox, as a
// hub adds it. After a while the fake Mac wakes: the hub sends the command
// down the line, and the runner of `./thread` takes it or refuses it. So a
// dev build shows each delivery line of thread screens spec 5.10.
//
// `DELETE /v1/threads/:thread/mailbox/:command` takes back a waiting command
// or removes a refused one. A message whose text starts with "/refuse" gets
// a refusal of the fake Mac, so the refused line shows too.
import {
  commandSchema,
  MAILBOX_REFUSAL,
  moveMailbox,
  receiptSchema,
  type Command,
  type Mailbox,
  type Receipt,
} from "@jrnxf/tiller/chat/protocol"

import { ASLEEP_ID } from "./fixtures/asleep"
import { OWNER_GIT_ASLEEP_ID } from "./fixtures/owner-git"
import { problem, type FakeModule } from "./http"
import { threadModule } from "./thread"

import type { FakeStore } from "./store"

/** The threads whose Mac sleeps. */
const ASLEEP = new Set([ASLEEP_ID, OWNER_GIT_ASLEEP_ID])

/** How long a command waits at the hub, then how long the send takes. */
const WAIT_MS = 6000
const SEND_MS = 2500

const COMMANDS_PATH = /^\/v1\/threads\/([^/]+)\/commands$/
const MAILBOX_PATH = /^\/v1\/threads\/([^/]+)\/mailbox\/([^/]+)$/

function mailboxOf(store: FakeStore, thread: string): Mailbox {
  return (store.thread(thread)?.state.mailbox ?? []) as Mailbox
}

/** Moves the mailbox for one event, and sends the new state. */
function move(
  store: FakeStore,
  thread: string,
  event: Parameters<typeof moveMailbox>[1],
) {
  const result = moveMailbox(mailboxOf(store, thread), event)
  if (result.kind === "moved") {
    store.setState(thread, { mailbox: [...result.mailbox] })
  }
  return result
}

/** The runner of the fake Mac takes the command, as the line would give it. */
async function deliver(
  store: FakeStore,
  command: Command,
  url: URL,
): Promise<Receipt> {
  if (
    command.type === "message.send" &&
    command.draft.text.startsWith("/refuse")
  ) {
    return receiptSchema.parse({
      command: command.id,
      state: "refused",
      reason: {
        code: "thread_archived",
        message: "The thread is archived on the Mac.",
      },
    })
  }
  const request = new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(command),
  })
  const response = await threadModule.handle(request, url, store)
  return receiptSchema.parse(await response?.json())
}

/** Waits, sends, then gives the receipt of the runner to the mailbox. */
function wake(store: FakeStore, thread: string, command: Command, url: URL) {
  setTimeout(() => {
    const sent = move(store, thread, { type: "send", command: command.id })
    // A command that its sender took back is gone: nothing to send.
    if (sent.kind !== "moved") return
    setTimeout(() => {
      void deliver(store, command, url)
        // A runner that fails to answer refuses the command, so the
        // mailbox does not keep it as sent for good.
        .catch((failure: unknown): Receipt => ({
          command: command.id,
          state: "refused",
          reason: {
            code: "runner_error",
            message:
              failure instanceof Error
                ? failure.message
                : "The Mac did not answer.",
          },
        }))
        .then((receipt) => move(store, thread, { type: "receipt", receipt }))
    }, SEND_MS)
  }, WAIT_MS)
}

/** Stores a command of a Mac that sleeps, and answers `waiting`. */
async function hold(
  request: Request,
  url: URL,
  store: FakeStore,
  thread: string,
): Promise<Response> {
  const parsed = commandSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success || parsed.data.thread !== thread) {
    return problem(400, "command_invalid", "The body is not a command.")
  }
  const command = parsed.data
  const stored = move(store, thread, {
    type: "store",
    command,
    runner: store.runner,
    at: Date.now(),
  })
  if (stored.kind === "refused") {
    return problem(409, stored.reason.code, stored.reason.message)
  }
  wake(store, thread, command, url)
  return Response.json({ command: command.id, state: "waiting" })
}

export const mailboxModule: FakeModule = {
  name: "mailbox",
  handle(request, url, fake) {
    const taking = MAILBOX_PATH.exec(url.pathname)
    if (taking !== null && request.method === "DELETE") {
      const thread = decodeURIComponent(taking[1] ?? "")
      const command = decodeURIComponent(taking[2] ?? "")
      const result = move(fake, thread, { type: "take_back", command })
      if (result.kind === "moved") {
        return Response.json({ command, state: "taken_back" })
      }
      const status = result.reason.code === MAILBOX_REFUSAL.sent ? 409 : 404
      return problem(status, result.reason.code, result.reason.message)
    }
    const sending = COMMANDS_PATH.exec(url.pathname)
    if (sending === null || request.method !== "POST") return null
    const thread = decodeURIComponent(sending[1] ?? "")
    if (!ASLEEP.has(thread)) return null
    return hold(request, url, fake, thread)
  },
}
