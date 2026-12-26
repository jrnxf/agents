# Waiting commands on screen

Status: built in PR 951.

Known gaps:

- The list row shows "1 waiting" next to the age of the state, not the age of the oldest waiting command. The summary gives only the count (`mailboxWaiting`). The age in the list needs one more summary field on the hub.
- When another device takes back a command, the line on the device that sent it reads "Sent to <Mac>" for good. `deliveryOf` reads a listed command that left the mailbox with no `DELETE` of this device as accepted. A real fix needs the hub to tell the sender, for example with a taken-back mark.
- The list count counts each waiting command (also a `turn.cancel` or an `option.set`), while the thread shows only waiting messages. Spec 5.8 says "1 waiting" counts the commands of the thread that wait (`mailboxWaiting`), so the list follows the spec, and the thread shows fewer.

Wave 4. Spec: [the hub copy and the mailbox](../spec.md), sections 5.8 ("How the owner sees a waiting command") and 5.12, rule 5, and the owner's pick 6.1.4.

## What

1. In the thread, on the device that sent it: the delivery line of the thread screens spec section 5.10, with "Take back" and the age: "Waiting for Studio Mac · 3h".
2. In the thread, on each other device: the `mailbox` field of the state lists each waiting command. The screen shows the message as pending, with "From your phone" and "Take back".
3. In the list: a row with `mailboxWaiting` above 0 shows "1 waiting" next to its state.
4. A `user.message` with a `from` of kind device shows as the owner's message, with "From your phone" (or the name of that device). It never shows as a notice.
5. "Take back" calls `DELETE /v1/threads/:thread/mailbox/:command`.

## Why

The owner sees each waiting command, so a message that waits 3d does not start work with no warning (the owner's pick 6.1.3). Each device shows "From your phone", the Mac too (the owner's pick 6.1.4).

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**The owner sees each waiting command.** A command that waits shows its age in the thread and in the list, with "Take back"."

Checks:

- A waiting command shows on the device that sent it and on each other device, with its age.
- Each time in the UI has no space between the number and the unit ("3h").
- A message of a device shows in the owner's bubble, not as a notice.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "a message from the phone shows as a notice on the Mac"

## Files

Changed: `web/src/components/thread/thread-turn.tsx` (the owner's bubble), `web/src/components/thread/thread-composer.tsx` (the delivery line), the list rows in `web/src/components/thin-sidebar.tsx` and `web/src/components/phone-home.tsx`, `chat/client/delivery.ts` (the delivery line), `chat/client/thread-turns.ts`.

The thread screens build and the thread tools build change these files too. Merge the base before review.

## Dependencies

Issue 07. Issue 06 (the hub source).
