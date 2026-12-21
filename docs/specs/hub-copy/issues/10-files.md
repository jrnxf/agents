# Files on the hub

Status: not built.

Wave 5. Spec: [the hub copy and the mailbox](../spec.md), section 5.10, rule 3, and the owner's pick 6.1.5.

## What

1. `PUT /v1/runner/files/:sha256` with the runner credential and the bytes. The hub checks the hash and the size, writes `hub-files/<sha256>` in its data folder (`DATA_DIR`), then the row in `hub_files`. The same hash again answers 200 with no write.
2. `GET /v1/runner/files/:sha256` with the runner credential gives the bytes of a file that a device uploaded to the hub. The runner reads them before it accepts the command that names the file.
3. The two paths join the mark of the sign-in issue 04 for the paths that a runner credential reaches.
4. The runner sends a file after the batch that names it is acked, and before it sends more files of later batches.
5. The limits of the runner store: an image up to 10 MiB, another file up to 50 MiB.
6. `GET /v1/attachments/:id` on the hub serves the bytes to a device. A file that has not come yet answers 404 with `file_pending`. The screen shows "On the Mac. Not copied yet."
7. A daily sweep deletes each file that no entry and no waiting command names.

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
- A device credential gets 403 `credential_kind` on the two runner file paths. A runner credential gets 403 on `GET /v1/attachments/:id`.
- A batch is never late because of a file.
- `bun preflight` passes.

## Tests

1. "a file with a wrong hash is stored"
2. "a large file holds back the next batch"
3. "the sweep deletes a file that a waiting command names"

## Files

New: `platform/http/routes/hub-files.ts`, `platform/hub/files.ts` (the store and the sweep), `runner/hub/files.ts`. Changed: `platform/http/routes/attachments.ts`, `platform/http/router.ts`, `runner/hub/line.ts`.

## Dependencies

Issues 02, 03 and 04. Sign-in issue 04 (the mark of the runner paths). The upload path of a device on the runner (`POST /v1/attachments`) comes from runner issue 08, whose attachment paths are not built yet.
