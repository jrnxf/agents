# The session frame names the commands that a device took back

Status: open. Found in the review of PR 945. Not built.

Spec: [the hub copy and the mailbox](../spec.md), section 5.8 ("How the owner sees a waiting command"). Thread screens spec 5.10, the delivery line.

## What happens

When a command leaves the mailbox, the `session` frame only drops its row. The device that sent it must guess why: the Mac took it, or another device took it back. PR 945 guesses from two facts (`deliveryOf`, `chat/client/delivery.ts`):

- The command was last listed as waiting, and the frame that drops it shows the line of the Mac closed (`owner.open: false`). The hub sends nothing on a closed line, so a take back removed it.
- The frame names no copy entry that the log of the device lacks (`copy` mark). On a resume the hub sends the state before the entries, so the `user.message` can still be on its way.

The guess fails in two cases:

1. **A take back seen with the line open.** The line is open but held for backpressure (`isOpen` is true while the line is held, `platform/hub/line.ts`), or the device resumes after the Mac woke. The device shows "Sent to the Mac" for good, with no Retry or Remove, until a reload.
2. **A receipt before the copy.** The Mac takes the command, and its receipt deletes the row before the copy of the `user.message` reaches the hub. If the line closes right after, the device shows "Taken back on another device" with Retry. A Retry press sends the message twice. Not measured.

## What to do

1. When `takeBack` of the mailbox (`platform/hub/mailbox.ts`) deletes a row, keep its command id for a short time, per thread: a tombstone.
2. Add the ids to the `session` frame of the hub, for example `takenBack: string[]`, beside `mailbox`.
3. In `deliveryOf`, show "Taken back on another device" only for a command in `takenBack`. Drop the `owner.open` and copy-mark rules: a command that leaves with no tombstone was sent.

## Acceptance check

- A take back with the line open (held for backpressure) shows "Taken back on another device" on the device that sent the message, with Retry and Remove.
- A message that the Mac took never shows "Taken back on another device", in any frame order, with the line open or closed.
- `bun preflight` passes.

## Tests

- One bug test in `chat/client/delivery.test.ts`: "a message taken back while the line is held shows as taken back".
- One hub test: "the session frame names a command that a device took back".

## Dependencies

PR 945 (the delivery line and the mailbox rows on screen).

<!--
Sources of each fact:
- deliveryOf and its rules: read, chat/client/delivery.ts on the PR 945 branch.
- isOpen is true while the line is held: read, platform/hub/line.ts:777-780 on the PR 945 branch, in the review of PR 945.
- The hub sends the state before the entries on a resume: read, threadFrames in platform/http/routes/threads.ts.
- takeBack deletes the row through moveMailboxRows: read, platform/hub/mailbox.ts:240.
-->
