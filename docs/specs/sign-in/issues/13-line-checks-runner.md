# The runner checks the hub of the line

Status: built in PR 633. The line client of hub copy issue 04 (PR 664) calls the checks.

Wave "Later". Spec: [sign-in and pairing](../spec.md), section 5.8 ("The runner checks the hub too" and "A refused line"), decision 6.2 item 11, and "done when" item 7.

## What

The hub copy spec owns the line client. This issue builds only the checks that the sign-in spec fixes in the runner. The line client of the hub copy spec calls them.

1. A check in the runner, in `runner/hub/check.ts`: `welcome` names the id of the hub. A runner that reads another id than the one in `hub.json` closes the line and reports `refused` with `hub_mismatch` in `GET /v1/hub`.
2. A 401 on the line: the runner stops the tries, reports `refused` in `GET /v1/hub`, and keeps its threads.
3. A 403 `forbidden` on the line is the peer rule of the guard, not a removal. The runner does not report it as "The hub removed this Mac".
4. A `welcome` with no hub id comes from a hub older than the field (thread protocol spec 5.7). The runner closes the line, stops its tries and says "Update the hub". It keeps its pairing.
5. A 401 from a server with another id: the runner reads `GET /v1/info` of the URL, with no credential, and reports `hub_mismatch` when it names another id.

## Why

A runner takes commands only from the hub that it paired with (decision 0007). A URL that now points to another server cannot feed it commands (spec section 5.8).

## Acceptance check

The rule of the spec that this issue builds, word for word:

- Spec section 5.8: "So a runner takes commands only from the hub that it paired with (decision 0007). A URL that now points to another server cannot feed it commands."

Checks:

- A runner that reads another hub id in `welcome` closes the line and reports `hub_mismatch`. ("Done when" item 7.)
- After a 401, the runner makes no more tries, and its threads stay.
- `bun preflight` passes.

## Tests

1. "a runner obeys a hub with another id"
2. "a runner tries again after a 401"
3. "a runner tries again for ever after a welcome with no hub id"
4. "a 401 from another server says that the hub removed this Mac"

## Files

New: `runner/hub/check.ts`. Changed: `runner/hub/pairing.ts` (the state `refused`). Hub copy issue 04 calls these checks from the line client.

## Dependencies

Issue 09 (`hub.json` and `GET /v1/hub`). Build it with hub copy issue 04, or just before it. Hub copy issue 04 depends on this one.
