# Push for runner threads

Status: not built.

Wave 5. Spec: [the hub copy and the mailbox](../spec.md), section 5.11, decision 6.2 item 7, and "done when" item 6.

## What

1. `platform/notify/thread-push.ts` checks each write of the copy, and pushes with the Web Push of today:

   | What changed | Push text | Setting |
   |---|---|---|
   | `needsYou` became true: an approval | Title, then "Wants to <tool summary>" | "Push to the phone" |
   | `needsYou` became true: a question | Title, then "Asks a question" | "Push to the phone" |
   | The state became `failed` | Title, then "Failed" | "Push to the phone" |
   | A turn ended with `result` and no card waits | Title, then "Done" | "Push when a thread ends" |
   | A waiting command was refused | Title, then "The Mac refused your message" | "Push to the phone" |

2. One push for each fact: the key is the thread id and the `seq` of the entry that made it.
3. No push while an app streams that thread on the hub.
4. The URL opens the thread: `/threads/:thread`.
5. The push of host runs stays as it is (`platform/notify/notifier.ts`).

## Why

The phone tells the owner when a Mac thread needs them, while the Mac app is shut or the Mac is away (spec section 5.11). The owner is looking at a thread that an app streams, so a push then is noise (decision 6.2 item 7).

## Acceptance check

- A push goes out when a copied thread needs the owner, and none while an app streams it. ("Done when" item 6.)
- A replay of the same batch after a drop sends no second push.
- A removed device gets no push: its push rows are gone (sign-in issue 07).
- `bun preflight` passes.

## Tests

1. "a replayed batch pushes the same fact twice"
2. "a thread that an app streams still pushes"

## Files

New: `platform/notify/thread-push.ts`. Changed: `platform/db/copy.ts` (a hook after each write), `platform/db/push.ts`.

## Dependencies

Issues 02, 03 and 05 (the open streams). Sign-in issue 07 (push rows per device).
