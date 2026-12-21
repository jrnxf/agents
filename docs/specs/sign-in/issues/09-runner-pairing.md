# The runner keeps a hub pairing

Status: not built.

Wave 4. Spec: [sign-in and pairing](../spec.md), sections 5.8 and 5.9, and decision 6.2 item 6.

## What

1. The runner keeps the hub URL, the hub id, the runner credential and the time of the pairing in `hub.json` in its data folder. The file has mode `0600`, in a folder of mode `0700`. A new module `runner/hub/pairing.ts` reads and writes it.
2. Three new paths on the socket of the runner, in `runner/server/server.ts`. Only the socket serves them, never the hub.
   - `GET /v1/hub`: `none`, `paired` with the hub URL, its id and name and whether the line is open, or `refused` with the code of the hub.
   - `PUT /v1/hub` with `{ url, code }`: the runner reads `GET /v1/info` of the URL, checks that the kind is `hub`, redeems the code with `{ code, kind: "runner", runner: { id, name } }`, and writes `hub.json`.
   - `DELETE /v1/hub`: the runner sends `DELETE /v1/runners/current` to the hub when it can, and deletes `hub.json`.
3. The `id` of the redeem is the runner id of `runner/identity.ts`. The name is `runnerName`.
4. The schemas come from `chat/protocol/access.ts` (issue 03).
5. "Opens the line" of `PUT /v1/hub` and "closes the line" of `DELETE /v1/hub` wait for the line client of the hub copy spec (hub copy issue 04). Until then `GET /v1/hub` answers `paired` with the line closed.

## Why

The Mac app pairs its own runner with a second pairing of the kind runner (spec section 5.7). The socket has the same guard as the file, and a process that can use the socket can already run code on the Mac (spec section 5.8). So a Keychain item adds no wall, and it would add a prompt risk on each update.

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**One credential for each device and each runner.** Two devices never share one. So the owner removes one device and the others keep working."
- "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."
- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."
- Spec section 5.8: "Only the socket serves them, never the hub."

Checks:

- After `PUT /v1/hub`, `hub.json` exists with mode `0600`, and its folder has mode `0700`.
- `GET /v1/hub` answers no credential.
- A second `PUT /v1/hub` with a new code replaces the credential. The hub holds one runner credential for that runner id (issue 01).
- `PUT /v1/hub` with a URL whose `GET /v1/info` is not a hub writes nothing.
- `bun preflight` passes.

## Tests

1. "hub.json is readable by other users"
2. "GET /v1/hub answers the runner credential"

## Files

New: `runner/hub/pairing.ts`. Changed: `runner/server/server.ts`, `runner/main.ts` (the path of `hub.json` in the data folder).

## Dependencies

Issues 01, 03, 04 and 07 (`DELETE /v1/runners/current`). Hub copy issue 04 builds the line that `PUT /v1/hub` opens.
