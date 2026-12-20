# The cut turn line and the delivery line

Wave 2. Spec: [the screens of a thread](../spec.md), sections 5.9 and 5.10.

## What

1. A view model in `chat/client/` that maps a `result` with the terminal reason `runner_restart` to the line and the action of the table in section 5.9.
2. The line in the conversation, in place of the answer of the cut turn. "Resume" sends `message.send` with the text "Go on from where you stopped.", the last sentence of the note of the runner. "Retry" sends `turn.retry`. With a queue, the queued messages run first: the line says so, with their count (section 5.9).
3. A turn that starts with `run.start` and `resumed: true` shows below the line, with no message of the owner.
4. The delivery line under a message that this device sent, by the mailbox of the hub, as the table of section 5.10 says: `waiting` gives "Waiting for the Mac" with "Take back". `sent` gives "Sent to the Mac" with no "Take back". `accepted`, `queued` or the `user.message` give "Taken by the Mac" with the time. `refused` gives "The Mac refused it: <reason>" with "Remove". `taken_back` removes the pending message and puts its text back into the field. "The Mac" is the name of the runner, or "the Mac" through the hub until that gap closes.
5. Keep the ids of the commands that this device sent in local storage, so the line survives a reload.
6. No delivery line on a device that did not send the message (section 5.14).

## Why

A restart of the runner cuts a turn with no word from the owner. The line says what happened and gives the one action that goes on. The delivery line answers "did my message from the phone reach the Mac".

## Acceptance check

- Each subtype of section 5.9 gives its line and its action in a table test.
- A turn cut with `runner_restart_approval` shows "Resume", and a click sends the fixed text.
- A command in the mailbox as `waiting` shows "Waiting for the Mac", and "Take back" sends the mailbox `DELETE`.
- A command in the mailbox as `sent` shows no "Take back".
- `bun preflight` passes.

## Tests

1. "a resumed turn offers Resume again" (the table test of the subtypes)
2. "a message that waits for the Mac shows as sent" (a unit test of the delivery state)

## Dependencies

Issue 01.
