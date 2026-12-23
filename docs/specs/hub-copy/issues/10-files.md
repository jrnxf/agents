# Files on the hub

Status: in review as a pull request (branch `feat/hub-copy-files`). The runner half is built as functions that the line client of issue 04 calls (see "What the build changed").

Wave 5. Spec: [the hub copy and the mailbox](../spec.md), section 5.10, rule 3, and the owner's pick 6.1.5.

## What

1. `PUT /v1/runner/files/:sha256` with the runner credential and the bytes. The hub checks the hash and the size, writes `hub-files/<sha256>` in its data folder (`DATA_DIR`), then the row in `hub_files`. The same hash again answers 200 with no write.
2. `GET /v1/runner/files/:sha256` with the runner credential gives the bytes of a file that a device uploaded to the hub (issue 11). The hub serves a file only when a waiting or sent command of that same runner names it. Each other hash answers 404, so a runner cannot learn which files exist. The runner reads the bytes before it accepts the command that names the file.
3. The two paths join the mark of the sign-in issue 04 for the paths that a runner credential reaches.
4. The runner sends a file after the batch that names it is acked, and before it sends more files of later batches.
5. The limits of the runner store: an image up to 10 MiB, another file up to 50 MiB.
6. A daily sweep deletes each file that no entry and no waiting command names.

## What the build changed

- **A name table, `thread_files`** (migration 0086): one row for each file that an entry of a copy names, written in the same transaction as the entries by `copyEntries`. A reset, a drop and `gone` delete the rows of the thread with its entries. The sweep and the put read this table. A daily scan of the JSON of `thread_entries` would grow with no bound, because the copy has no prune.
- **One walk finds the files**, `namedFileRefs` of `chat/protocol/files.ts`. It reads three shapes, not event types: an attachment reference (`{ id, kind, bytes }`), the `file` of a cut string and the `attachment` of a page note. An event type of a later version names its files with no change. The hub (the name table, the read check, the sweep) and the runner (the sender, the fetch) use it.
- **`hub_files.last_put_at`** (migration 0086): each put moves it, a repeat put too. The sweep deletes a file only when its last put is older than 24h. So a device upload (issue 11) that comes just before its command is safe.
- **A put of a file that no entry of the runner names answers 409 `file_unnamed`.** The runner sends a file only after the batch that names it is acked, so this costs a good runner nothing. It keeps a runner credential from filling the disk with bytes that no thread holds.
- **The sweep keeps the files of sent commands too**, not only waiting ones. A sent command goes back to waiting after a drop of the line (spec 5.8), and the runner must still read its files then. A refused command keeps no file.
- **A put of a held file still reads and hashes the whole body.** It answers 200 only for the same bytes, with no write. Both paths check the free disk first. So the answer to wrong bytes does not say whether the hub holds the file. The time of the answer can say it: only a new file writes and syncs a temp file. A runner can learn this only of a hash that it names, and each runner of a hub belongs to its one owner.
- **The body streams with no lock.** A put then takes a lock of its id for the check, the rename and the row. The sweep takes the same lock, so it never deletes a file that a put just answered for, and it skips an id that a put holds. A body that trickles holds back no other put, no sweep and no shutdown. The hub is one process (spec 5.1).
- **The delete of the sweep checks the commands again**, in the same statement: no waiting or sent command may hold the id in its text. The read of the commands at the start of the sweep is the first guard. Issue 11 has the device put each file before each command.
- **The server takes a body of 50 MiB and room to spare** (`HUB_FILE_REQUEST_BYTES`). Before, its cap was the 26 MiB of the upload of a host run. Each other route keeps its own cap: the guard refuses a declared body over 1 MiB, `readBody` reads 64 KiB, and each byte route checks its Content-Length first.
- **A put refuses an empty file**, as the runner store does, and keeps `SANDBOX_MIN_FREE_DISK_GB` free, as the upload of a host run does (507 below it). The check counts the lengths of the puts in flight, which the disk does not show yet, so parallel puts cannot pass the floor together. A put stops counting when it ends: written, refused or cut off.
- **The sender drops a file only on a refusal with a code of the hub** (400, 409 or 413). The same status with no code comes from a proxy in front of the hub. The file then keeps its hold and goes after the others. After 10 such refusals the sender lets go of the file, with one line in the log: the 10 tries of one request of rclone (`--low-level-retries`). The count starts again with the runner. A 503 `unavailable` (the sweep took a held file during the put) and any other status try again.
- **The runner half is functions, not a change to `runner/hub/line.ts`.** The line client (issue 04) and the mailbox of the runner (issue 07) are not built. `runner/hub/files.ts` gives them `createFileSender` (the line calls `acked` after each ack, `resume` when a line opens, and `forget` on `DELETE /v1/hub`) and `fetchCommandFiles` (the mailbox calls it before it accepts a command). Issue 04 wires them.
- **The queue of the sender is the holds of the owner `hub`** in the attachment store of runner issue 09, so it needs no new runner store version. After a restart, the files that were left go in the order of their ids: `attachment_refs` keeps no insert order. Each one was acked before any new batch, so the files of earlier batches still go first.

## Why

The phone shows an image while the Mac sleeps, which is the point of the copy (the owner's pick 6.1.5). A file never blocks a batch.

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**The copy never blocks a turn.** The runner writes its log first. The line sends later."

The security rules of the sign-in spec that these paths carry, word for word:

- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."
- The hub copy spec adds these two paths to what a runner credential reaches. No other path joins that mark: the route walk of sign-in issue 04 lists the marked paths, and a test fails on a new one.

Checks:

- A file with a wrong hash is refused, and nothing is written.
- A device credential gets 403 `credential_kind` on the two runner file paths.
- Runner A cannot read a file of runner B. A file that a command of runner B names answers 404 on `GET /v1/runner/files/:sha256` with the credential of runner A. The same hash answers 200 with the credential of runner B.
- A batch is never late because of a file.
- `bun preflight` passes.

## Tests

1. "the hub keeps only bytes that have the hash and the size of their path" (`platform/http/hub-files.test.ts`)
2. "a file that the hub did not get goes again after a restart" (`runner/hub/files.test.ts`): the acks return while a put waits, and the queue outlives the runner.
3. "the sweep deletes only an old file that nothing names" (`platform/http/hub-files.test.ts`), with the sweep that takes a held file during a put (503).
4. "a runner reads only a file that a command of its own names" (`platform/http/hub-files.test.ts`), with the 403 of a device credential.
5. "a put keeps the free disk, with the puts in flight counted" (`platform/http/hub-files.test.ts`): a held file gets the same 507 as an unknown one.
6. "a file that a proxy refuses waits behind the others, for a few tries" (`runner/hub/files.test.ts`)
7. "the runner keeps no bytes from the hub that do not fit their id" (`runner/hub/files.test.ts`)
8. The route walk of sign-in issue 04 lists the runner paths (`platform/http/sign-in.test.ts`).

## Files

New: `platform/http/routes/hub-files.ts`, `platform/hub/files.ts` (the store and the sweep, which issue 11 writes to too), `platform/db/hub-files.ts`, `platform/db/migrations/0086_thread_files.sql`, `chat/protocol/files.ts`, `runner/hub/files.ts`. Changed: `platform/http/router.ts`, `platform/db/copy.ts`, `platform/db/schema.ts`, `platform/http/server.ts`, `platform/main.ts`, the attachment store of the runner (`held`). Issue 04 changes `runner/hub/line.ts`.

## Dependencies

Issues 02, 03, 04 and 11 (the device upload that item 2 serves). Sign-in issue 04 (the mark of the runner paths). [Runner issue 09](../../runner/issues/09-attachment-store.md) (built in PR 556) gives the store of the runner half.
