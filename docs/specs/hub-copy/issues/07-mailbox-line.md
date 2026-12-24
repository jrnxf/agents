# The mailbox through the line

Status: built in PR 786.

Wave 4. Spec: [the hub copy and the mailbox](../spec.md), section 5.8, rules 4 and 5, the owner's picks 6.1.3 and 6.1.4, decisions 6.2 items 1 and 5, and "done when" item 3.

## What

1. `POST /v1/threads/:thread/commands`. The hub checks the credential, the schema, and that the runner of the thread is known and not removed.
2. The hub stores the command in `mailbox_commands` as `waiting`, with the id of the device that sent it. Only then does it send it.
3. The hub writes `from: { kind: "device", device, name, client }` on the command, from the credential of the request (issue 01). A `from` that the client sent is dropped.
4. When the line of the runner is open, the hub sends the command and waits up to 5s for the receipt. A receipt in time is the answer. Else the answer is `{ command, state: "waiting" }`, and the receipt settles the row later.
5. When the line opens, the hub sends each waiting command of the runner in `position` order, after `welcome` and before `index`.
6. A drop of the line puts each `sent` command with no receipt back to `waiting` (`moveMailbox`).
7. `DELETE /v1/threads/:thread/mailbox/:command` takes back a waiting command, from any signed-in device. A command that the hub sent gets `mailbox_sent`.
8. The runner keeps the `from` of a command on the `user.message` that the command writes. The runner takes a `from` of kind device only from the line, never from its socket. A command on the socket has no `from`: it came from the Mac.
9. No expiry (the owner's pick 6.1.3).
10. Each mailbox write calls `bus.publish(thread)`.

## Why

The mailbox is the owner's decision 0007: a message waits for a Mac that sleeps. The hub writes the device from the credential, so a client cannot claim another device (the owner's pick 6.1.4). The 5s answer gives the common case one round trip.

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**The hub stores before it sends.** Each command goes to the mailbox first, in one transaction. Only then does the hub send it down the line."
- "**The owner sees each waiting command.** A command that waits shows its age in the thread and in the list, with "Take back"." (Issue 08 builds the screens.)
- The owner's pick 6.1.4: "The hub writes the field from the credential, so a client cannot claim another device."

Checks:

- A command sent while the line is closed waits, shows in `mailbox`, and reaches the runner once when the line opens. A command taken back never reaches it. ("Done when" item 3.)
- A repeat of a command after a drop gets the first receipt of the runner (protocol rule 6).
- A command that carries a `from` of another device gets the `from` of its own credential.
- A `from` of kind device on the socket of the runner is refused.
- `bun preflight` passes.

## Tests

1. "a command sent while the line is closed reaches the runner twice"
2. "a command taken back reaches the runner"
3. "a client claims another device in from"
4. "a command on the socket of the runner carries a from of a device"
5. "a message from the owner's phone reaches the driver as a message not from the owner"

## Files

New: `platform/http/routes/mailbox.ts` or a part of `platform/http/routes/threads.ts`. Changed: `platform/hub/line.ts`, `platform/db/mailbox.ts`, `runner/hub/line.ts`, `runner/queue/queue.ts` (it copies `from` already, but it treats every `from` as not the owner: exempt the `device` kind from `fromHeading`, from the escape of agent text and from the change of a steer to `auto`, because a device message is the owner's own words), `runner/server/server.ts` (refuse a device `from` on the socket).

The thread tools issue 03 refuses `from` on the socket too. Build on its check if it has landed.

## Dependencies

Issues 01, 03, 04 and 05. Sign-in issue 04 (the credential id of the request).

## What changed in the build

- The routes live in `platform/http/routes/mailbox.ts`, and the delivery in `platform/hub/mailbox.ts`: one chain for each runner, so a send and a drop never run beside each other.
- The hub drops `sent` commands at three points, not one: when the line closes, when a new line opens, and once at the start of the hub. A hub that stopped with a command sent could else never take it back.
- The mailbox holds at most 1,000 commands for each runner (429 `mailbox_full`). A body has at most 128 KiB. One credential holds at most 32 waits for a receipt. A closed line answers `waiting` at once.
- Only a receipt on the line of the runner of the command settles it.
- The hub writes `from` only on `thread.create`, `message.send` and `pr.fix`, the commands whose schema has the field.
- The runner line gets the files of a command from the hub before the core runs it (`fetchCommandFiles`). Without this, the Mac refused each phone message with an image.
- The `thread.read` tool shows no `from` for a device message: it is the owner's.
- Test 4 is one assertion in the test of `from` on the socket in `runner/server/server.test.ts`. Three tests were added: "a runner settles a command of another runner", "a command that the hub sent before its restart cannot be taken back" and "a message from the phone with an image is refused by the Mac".
