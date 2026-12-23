# A device uploads a file to the hub

Status: not built.

Wave 5. Spec: [the hub copy and the mailbox](../spec.md), sections 5.5 (`hub_files`) and 5.10, rule 3. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.6 and 5.9.

## What

1. `POST /v1/attachments` on the hub, with a device credential and the bytes. The hub checks the size against the limits of the runner store (an image up to 10 MiB, another file up to 50 MiB), writes `hub-files/<sha256>` in its data folder (`DATA_DIR`), then the row in `hub_files`. It answers the id. The id is the SHA-256 of the bytes, the key of `hub_files` (spec section 5.5). The same bytes again answer the same id with no write.
2. `GET /v1/attachments/:id` on the hub serves the bytes to a device. A file that has not come from the Mac yet answers 404 with `file_pending` (issue 01).
3. The screen shows "On the Mac. Not copied yet." in place of a file that answers `file_pending`. It shows the name of the file from the entry.
4. The `upload` function of the client sends the bytes to the source that it talks to (protocol section 5.9). On the hub source of issue 06, that is this path.
5. A device puts each file again before each command that names it, even a file that the hub holds. The put moves `last_put_at` of `hub_files`, and the sweep of issue 10 keeps a file 24h after its last put. So the sweep cannot delete a file between its put and its command. The delete of the sweep also checks the waiting and sent commands, as a second guard. The hub reads and hashes a repeat put, so it answers the same id only for the same bytes.

## Why

A command with attachments keeps their bytes on the hub, and the runner gets them before it accepts the command (protocol section 5.6). So a phone that sends an image to a sleeping Mac must put the bytes on the hub first. Issue 10 then gives them to the runner. The phone also reads a file that the Mac sent with this path.

## Acceptance check

The security rules of the sign-in spec that these paths carry, word for word:

- "**Each request proves who sent it.** The hub answers no request without a credential, a token of today on its own routes, or a public path. The peer address never replaces a credential."
- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."

Checks:

- A request with no credential gets 401 on both paths.
- A runner credential gets 403 `credential_kind` on both paths.
- A file over its limit is refused with 413, and nothing is written.
- An upload of the same bytes twice writes one file and one row.
- A file that the Mac has not sent yet answers 404 `file_pending`, and the screen shows "On the Mac. Not copied yet."
- `bun preflight` passes.

## Tests

1. "a runner credential uploads a file to the hub"
2. "a file over the limit is written to the hub"
3. "a file that the Mac has not sent shows as missing"

## Files

New: `platform/hub/uploads.ts`. Changed: `platform/http/routes/attachments.ts` (it holds `/api/attachments` and `/api/attachments/:id` today, and the `/v1` paths go beside them), `platform/http/router.ts`, `platform/hub/files.ts` (issue 10 makes it, so whichever lands second merges the base), `chat/client/threads/` (the hub source), `web/src/api/attachments.ts` and `web/src/hooks/use-uploads.ts` (the upload), and the file view in `web/src/components/thread/thread-phone.tsx`.

## Dependencies

Issues 01 (`file_pending`), 02 (`hub_files`) and 06 (the hub source). Sign-in issue 04 (the proof on each request). Issue 10 builds on this issue: its `GET /v1/runner/files/:sha256` serves the files that this path writes.
