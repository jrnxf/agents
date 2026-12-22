# Attachment store hardening

Status: built in the pull request of the branch `feat/attachment-store-hardening`.

A follow-up of issue 09. The re-review of the attachment store pull request (PR 556) found three faults in the store that the pull request left out. Spec: [the runner](../spec.md), section 5.9. Code: `runner/attachments/store.ts`, `runner/server/server.ts`.

## What

1. One home for the three refusals of a draft. Spec section 5.9 lists `attachment_unknown`, `name_invalid` and `attachments_too_large` together, as the refusals of `message.send` and `thread.create`. In code they split:
   - `attachment_unknown` and `attachments_too_large` are in the shared `REFUSAL` list of `chat/protocol/commands.ts` (lines 273 and 275).
   - `name_invalid` is in `HOST_REFUSAL` of `runner/thread/host.ts` (line 138), the list of refusals that only the thread host gives.

   Move `name_invalid` to the shared list, as `nameInvalid`, so a client reads all three from one place. The code string does not change. The host answer for the upload route is a separate path and does not change.
2. A stored file that does not match its row is not served.
   - `open()` (`store.ts`, line 316) checks that the file exists and nothing else. A file that the disk damaged is served with 200 and the right headers, and its id says "these bytes never change" (`Cache-Control: immutable`).
   - The repair in `put` (lines 286 to 292) checks only `stored.size !== known.bytes`. A file with the right size and other bytes passes as good. A short file is caught there, but `open()` serves it until someone uploads the same bytes again.

   Change `open()` to answer null (so the route answers 404 `attachment_unknown`) when `file.size` differs from `row.bytes`. The next upload of the same bytes then repairs the file through the existing rename. A file with the right size and wrong bytes is a case that a size check cannot see. The sweep may hash a file that it finds, and drop the row and the file when the hash is not its name. Do the size check in this issue. Do the hash check in the sweep only if it costs under 1s for 1 GB on the owner's Mac (measure it first).
3. The fsync of the folder. `put` makes the bytes durable with `datasync()` on the temp file (line 191). It then renames the file to its hash (line 291) and writes the row. It never syncs `attachments/` itself. After a power loss, the row can exist while the name does not. Open the folder after the rename, call `datasync()` on it, and close it. Do this before `rows.add`. A crash then leaves a file with no row, which the sweep already removes, and never a row with no file.

## Why

A reference with an id says that the bytes are those bytes. Today a reader gets a wrong file with a 200, and the first sign is a broken image or a wrong file in a turn. The fsync closes the one crash order that the sweep does not repair.

## Acceptance check

- A client of the runner reads `name_invalid` from the same list as the other two refusals. Spec section 5.9 and the code agree.
- A file that is shorter or longer than its row answers 404 on `GET /v1/attachments/:id`. A new upload of the same bytes makes the read answer 200 again.
- `put` calls `datasync()` on the folder after the rename, and before the row.
- `bun preflight` passes.

## Tests

1. "a stored file with the wrong size is not served, and a new upload repairs it"

The move of the refusal code and the fsync need no test of their own: the type checker guards the first, and a crash test of a power loss does not exist on this machine.

## Dependencies

Issue 09. Check before the work starts that no open pull request moved `name_invalid` already. PR 560 (attachments to the Claude driver) does not touch it.
