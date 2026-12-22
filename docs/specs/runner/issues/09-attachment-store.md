# The attachment store and its two paths

Status: built in PR 556.

Wave 6. Spec: [the runner](../spec.md), rule 8, sections 5.9 and 5.16, and the owner's picks of 2026-12-21 (items 1 to 4). Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.9 and 5.11.

## What

1. The protocol additions of spec section 5.15 that this issue needs, in `chat/protocol/`:
   - A schema of the upload answer, `{attachment}`, with the reference of `attachmentRefSchema` plus optional `mediaType`, `width` and `height`. It goes next to `attachmentRefSchema` in `chat/protocol/schema.ts`. `upload` of `web/src/api/protocol-client.ts` reads the answer with it, in place of its own `uploadSchema`.
   - The refusal codes `attachment_unknown` and `attachments_too_large` in `REFUSAL` of `chat/protocol/commands.ts`.
2. The tables `attachments` and `attachment_refs` of spec section 5.16, in `runner/store/schema.ts`, with a new schema version in `runner/store/migrate.ts`. Other issues of this round add tables too. Each one takes the next free version when it lands.
3. A module `runner/attachments/` that owns the bytes. It reads and writes only `attachments/` of the data folder:
   - `put(body, name, { expect? })`: write the body to a temp file in `attachments/`, and hash it as it reads. Find the kind from the first bytes. Check the limits. Rename the temp file to its hash, with mode `0600`, and write the row. When the hash exists, remove the temp file and write nothing. With `expect`, a hash that differs refuses the bytes and writes nothing. Hub copy issue 10 passes `expect` when it fetches a device file.
   - `open(id)`: the row and a read of the bytes, or null.
   - `hold(owner, id)` and `release(owner, id)`: a row of `attachment_refs`. The owner is a thread, or `hub` for the line to the hub (spec section 5.9, "The sweep").
   - `sweep(now)`: remove each file and row that no row of `attachment_refs` names and that is older than 24h.
   - The limits of spec section 5.9 are constants here: an image up to 10 MiB, another file up to 50 MiB, 100 references and 80 MiB for each message.
4. The kind from the bytes. `platform/attachments/sniff.ts` is pure. Move it to `chat/server/`, and let the host import it from there. The runner imports nothing from `platform/`. An SVG stays a file.
5. The two paths on the socket, in `runner/server/server.ts`, as spec section 5.9 says:
   - `POST /v1/attachments?name=<name>`: 411 with no `Content-Length`, 400 for an empty body, 400 `name_invalid` (1 to 255 characters, no `/`, no control character and no leading `.`, as the host checks), 413 `file_too_large` from the header before the body is read, 413 `image_too_large` after the kind is known, and 201 with `{attachment}`. An upload works while "Pause new runs" is on.
   - `GET /v1/attachments/:id`: 404 for an id that is not 64 lowercase hex characters, and for an unknown hash. The media type of an image, or `application/octet-stream` with `Content-Disposition: attachment` and the first name, written as `disposition()` of `platform/http/routes/attachments.ts` writes it. Each answer has the three headers of spec section 5.9.
   - The upload is the one path of the server that reads a large body. It streams the body to `put`, and never holds the whole file in memory.
6. The limits of a message, in `runner/thread/host.ts`. At `message.send` and `thread.create`, before the queue sees the draft:
   - Each `id` names a row of `attachments`. Otherwise refuse with `attachment_unknown`.
   - At most 100 references, and at most 80 MiB in all from the sizes of the rows. Otherwise refuse with `attachments_too_large`.
   - Write a row of `attachment_refs` for each reference, in the same transaction as the `user.message` (spec rule 2).
   - A `thread.delete` removes the rows of `attachment_refs` of the thread in its own transaction.
7. A driver says whether it takes files. The thread host refuses `attachments_unsupported` only when the driver of the thread takes none, after the checks of item 6. The fake driver (`runner/drivers/fake.ts`) takes files from this issue on, and ignores their bytes. The Claude driver takes none until issue 10.
8. The sweep runs at the start of the runner and then each hour, from `runner/core/core.ts`.

## Why

The Mac app must work with no hub (spec section 1, the second round). Three issues of two other specs wait on these two paths (the owner's picks of 2026-12-21, item 3). They are notes issue 07 and the runner half of hub copy issues 10 and 11. Runner issue 08 left the paths out ("What it does not do"). One store, keyed by the hash, gives the runner and the hub copy the same id for one file (hub copy issue 10).

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- Rule 8: "**The bytes of a file never change.** The id of an attachment is the SHA-256 of its bytes. The runner gives the agent a copy, never the stored file."
- Section 5.9, the upload: "Then it finds the kind from the first bytes, as `platform/attachments/sniff.ts` does: PNG, JPEG, GIF or WebP with a size is an image, and each other file is a file. An SVG is a file, because it can hold a script."
- Section 5.9, the read: "Each answer has `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cache-Control: private, max-age=31536000, immutable`."
- Section 5.9, the sign-in of the two paths: "The runner serves both paths on its socket only, with no token. The file mode of the socket is the check of the owner, as the sign-in spec says for each path of the app to the runner ("App to runner | The Mac app | None. The file mode of the socket"). The two paths never reach the line to the hub."
- Section 5.7: "It is a security boundary: a person who can send a command to the runner can run code on the Mac."

Checks:

- An upload of the same bytes two times gives one id and one file (spec section 9, item 7).
- An image of 11 MiB gets 413 `image_too_large`, and no file or row is left (spec section 9, item 7).
- A `Content-Length` over 50 MiB gets 413 `file_too_large` before the runner reads the body.
- An upload whose name holds a control character, such as a line break, gets 400 `name_invalid`.
- A read of a file named `a"b é.pdf` gives an ASCII `filename` and a UTF-8 `filename*`, as the host does.
- An SVG with a script uploads as a `file`. Its read gives `application/octet-stream`, `Content-Disposition: attachment`, `nosniff` and the sandbox policy.
- A read of each id gives its bytes with `nosniff` and the sandbox policy (spec section 9, item 7).
- `put` with an `expect` that differs from the hash of the bytes writes no file and no row.
- A message with 101 references, or with 81 MiB in all, is refused, and the log holds no entry of it (spec section 9, item 8).
- With the fake driver, a message with two attachments runs a turn, and `attachment_refs` holds both rows.
- The sweep removes an unsent upload older than 24h, and keeps a file that a thread or `hub` holds.
- `bun preflight` passes.

## Tests

1. "an upload of the same bytes twice stores two files"
2. "an image over 10 MiB is stored"
3. "an SVG upload runs a script when the app opens it"
4. "a device file with the wrong hash is stored" (the `expect` of `put`)
5. "a message over the limits of a message reaches the log"
6. "the sweep removes a file that a thread still names"
7. "a file name with a line break shows as two lines"

## Files

New: `runner/attachments/store.ts`, `runner/attachments/limits.ts`, `chat/server/sniff.ts` (moved from `platform/attachments/sniff.ts`). Changed: `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/server/server.ts`, `runner/thread/host.ts`, `runner/core/core.ts`, `runner/drivers/fake.ts`, `runner/queue/types.ts` (the driver says whether it takes files), `chat/protocol/commands.ts`, `chat/protocol/schema.ts` (the upload answer, next to `attachmentRefSchema`), `web/src/api/protocol-client.ts` (its `uploadSchema` goes), and the imports of the sniff in `platform/`.

## Dependencies

Inside this spec: issue 08 (the server on the socket). Issue 06, test 12 ("a queued draft with attachments jams the thread") then runs with a driver that takes no files.

Across specs, these wait on this issue:

- Notes issue 07 (the page layer) needs `POST /v1/attachments` and `GET /v1/attachments/:id`, so a page can show at all. An agent page on a Mac also needs issue 11 (`chat.show`).
- Hub copy issue 10, the runner half. Item 2: the line fetches a device file and stores it with `put` and `expect`. Item 4: the line reads the bytes with `open`, and holds each file with `hold("hub", id)` until the hub has it. A wrong hash or a file over a limit refuses the command, with `attachment_unknown` (spec section 5.9, "The hub copy").
- Hub copy issue 11. The hub serves its own copy of the same two paths, with the same limits (an image up to 10 MiB, another file up to 50 MiB). The client reads the same answer shape from both.

## What it does not do

- The files of a message to the Claude driver, and `can.attachments`: issue 10.
- `Range` reads and video (spec section 10).
- The line to the hub. Hub copy issue 10 builds it on `put`, `open` and `hold`.
