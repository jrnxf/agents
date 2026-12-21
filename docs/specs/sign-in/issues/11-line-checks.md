# The checks of the line

Status: not built.

Wave "Later". Spec: [sign-in and pairing](../spec.md), sections 5.8 ("The line", "The runner checks the hub too" and "A refused line") and 5.12, decision 6.2 item 11, and "done when" items 5 and 7.

## What

The hub copy spec owns the line: its transport, its frames, its time-outs and its reconnect. This issue builds only the checks that the sign-in spec fixes. The line server and the line client of the hub copy spec call them.

1. A check on the request that opens the line, in `platform/access/line.ts`: the request carries `Authorization: Bearer <agr_…>`, and the credential is of the kind runner and is valid. Else 401 `signin_required`, or 403 `credential_kind`.
2. A check of `hello`: the runner id of `hello` is the id bound to the credential. Else the hub closes the line with the code `runner_mismatch`.
3. A check of each frame: it acts only for that runner. Protocol section 5.7 has the rule for entries already.
4. A check in the runner, in `runner/hub/check.ts`: `welcome` names the id of the hub. A runner that reads another id than the one in `hub.json` closes the line and reports `refused` with `hub_mismatch` in `GET /v1/hub`.
5. A 401 on the line: the runner stops the tries, reports `refused` in `GET /v1/hub`, and keeps its threads.
6. A removal of a runner (issue 07) closes its open line through the map of `platform/access/connections.ts`.

## Why

A runner takes commands only from the hub that it paired with (decision 0007). A URL that now points to another server cannot feed it commands (spec section 5.8). The hub, in turn, lets a runner credential act only for its own runner.

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**Each request proves who sent it.** The hub answers no request without a credential, a token of today on its own routes, or a public path. The peer address never replaces a credential."
- "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."
- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."
- Spec section 5.8: "So a runner takes commands only from the hub that it paired with (decision 0007). A URL that now points to another server cannot feed it commands."

Checks:

- A removal of a runner closes its line, and its next connect gets 401. ("Done when" item 5.)
- A runner that reads another hub id in `welcome` closes the line and reports `hub_mismatch`. ("Done when" item 7.)
- A `hello` with another runner id closes the line with `runner_mismatch`.
- The credential goes in a header on the request that opens the line, never in its URL.
- `bun preflight` passes.

## Tests

1. "a runner obeys a hub with another id"
2. "a runner credential opens the line of another runner"
3. "a removed runner keeps its open line"

## Files

New: `platform/access/line.ts`, `runner/hub/check.ts`. Changed: `platform/access/connections.ts`. Hub copy issues 03 and 04 call these checks from the line server and the line client.

## Dependencies

Issues 01, 04, 07 and 09. Build it with hub copy issues 03 and 04, or just before them. Those issues depend on this one.
