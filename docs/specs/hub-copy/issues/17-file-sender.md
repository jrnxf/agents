# Send the files of copied threads to the hub

Status: in review as a pull request (PR 804).

Spec: [the hub copy and the mailbox](../spec.md), section 5.10, rule 3, and the owner's pick 6.1.5. Issue 10 built the sender as functions. This issue wires the sender into the line.

## What

1. The runner makes one file sender (`createFileSender` in `runner/hub/files.ts`) with the attachment store. Each put goes to the hub of the line that got `welcome`.
2. After the hub acks a batch, the line calls `acked` with the entries of that batch. `acked` returns at once, so a file never holds back a batch (rule 3).
3. When a line opens and gets `welcome`, the line calls `resume`.
4. When the pairing ends (`DELETE /v1/hub` on the runner socket), or the runner pairs with another hub, the line calls `forget`. The sender lets go of each file that it holds for the hub and sends no more.
5. When the runner stops, it calls `stop`. The holds stay, so the queue comes back after a restart.

## Why

Today no code calls `createFileSender`: only `runner/hub/files.test.ts` does. So the hub never gets the files that the entries of a copied thread name. The phone then shows "On the Mac. Not copied yet." for every image of a Mac thread, even while the Mac is awake. That is the case that the owner's pick 6.1.5 was made for. Issue 07 wired the other half, `fetchCommandFiles`, for the files of a command.

## Acceptance check

- An image in a copied thread reaches the hub after its batch is acked, and the phone shows it while the Mac sleeps.
- A batch is acked even while a file put waits or fails.
- After `DELETE /v1/hub`, the runner sends no more files and holds none for the hub.
- After a pair with another hub, the files go to the new hub only.
- `bun preflight` passes.

## Tests

1. "an image of a copied thread reaches the hub after its batch is acked"
2. "the files of a runner that leaves the hub stay on the Mac"
3. "a runner that pairs with another hub sends its files to that hub only"
4. "a hub that redirects a put gets the file sent nowhere else"

## Files

Changed: `runner/hub/line.ts` (make the sender, keep the sent batch on each copy, call `acked` on `ack` with the entries up to the acked `seq`, `resume` on `welcome`, `forget` in `leave` and in a `pair` with another hub, `stop` in `stop`), `runner/hub/files.ts` (the put refuses a redirect, so the bytes never reach another server), `runner/hub/line.test.ts`, `runner/hub/files.test.ts`.

The put goes only to the hub of the line that got `welcome`. With no such line, the sender waits.

## Dependencies

Issue 04 (PR 664), issue 07 (PR 786) and issue 10 (PR 663).
