# Files on the hub

Status: not built.

Wave 5. Spec: [the hub copy and the mailbox](../spec.md), section 5.10, rule 3, and the owner's pick 6.1.5.

## What

1. `PUT /v1/runner/files/:sha256` with the runner credential and the bytes. The hub checks the hash and the size, writes `hub-files/<sha256>` in its data folder (`DATA_DIR`), then the row in `hub_files`. The same hash again answers 200 with no write.
2. `GET /v1/runner/files/:sha256` with the runner credential gives the bytes of a file that a device uploaded to the hub (issue 11). The hub serves a file only when a waiting or sent command of that same runner names it. Each other hash answers 404, so a runner cannot learn which files exist. The runner reads the bytes before it accepts the command that names the file.
3. The two paths join the mark of the sign-in issue 04 for the paths that a runner credential reaches.
4. The runner sends a file after the batch that names it is acked, and before it sends more files of later batches.
5. The limits of the runner store: an image up to 10 MiB, another file up to 50 MiB.
6. A daily sweep deletes each file that no entry and no waiting command names.

## Blocked

Blocked until [runner issue 09](../../runner/issues/09-attachment-store.md) lands. It builds `POST /v1/attachments` and `GET /v1/attachments/:id` on the runner. It also builds the store that items 2 and 4 use: `put` with `expect`, `open` and `hold`.

The blocked half is the runner side: item 2 (the runner reads a device file before it accepts the command) and item 4 (the runner sends the files that its entries name). Until runner issue 09 lands, the runner stores no attachment, so neither has a file to move.

The hub half is not blocked. Items 1, 3, 5 and 6 build and test with the fake runner of issue 03: the store, the two runner paths and the sweep.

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

1. "a file with a wrong hash is stored"
2. "a large file holds back the next batch"
3. "the sweep deletes a file that a waiting command names"
4. "a runner reads a file that a command of another runner names"

## Files

New: `platform/http/routes/hub-files.ts`, `platform/hub/files.ts` (the store and the sweep, which issue 11 writes to too), `runner/hub/files.ts`. Changed: `platform/http/router.ts`, `runner/hub/line.ts`.

## Dependencies

Issues 02, 03, 04 and 11 (the device upload that item 2 serves). Sign-in issue 04 (the mark of the runner paths). The runner half waits for [runner issue 09](../../runner/issues/09-attachment-store.md) (see Blocked).
