# The checks of the line on the hub

Status: built in PR 622.

Wave "Later". Spec: [sign-in and pairing](../spec.md), sections 5.8 ("The line") and 5.12, and "done when" item 5 (its runner half).

## What

The hub copy spec owns the line: its transport, its frames, its time-outs and its reconnect. This issue builds only the checks that the sign-in spec fixes on the hub. The line server of the hub copy spec calls them.

1. A check on the request that opens the line, in `platform/access/line.ts`: the request carries `Authorization: Bearer <agr_…>`, and the credential is of the kind runner and is valid. Else 401 `signin_required`, or 403 `credential_kind`.
2. A check of `hello`: the runner id of `hello` is the id bound to the credential. Else the hub closes the line with the code `runner_mismatch`.
3. A check of each frame: it acts only for that runner. Protocol section 5.7 has the rule for entries already.
4. A removal of a runner (issue 07) closes its open line through the map of `platform/access/connections.ts`.

## Why

The hub lets a runner credential act only for its own runner (spec section 5.8). A removed runner must lose its line at once, as a removed device loses its streams.

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**Each request proves who sent it.** The hub answers no request without a credential, a token of today on its own routes, or a public path. The peer address never replaces a credential."
- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."
- Spec section 5.8: "The runner id of `hello` is the id bound to the credential. Else the hub closes the line with the code `runner_mismatch`."

Checks:

- A removal of a runner closes its line, and its next connect gets 401. ("Done when" item 5.)
- A `hello` with another runner id closes the line with `runner_mismatch`.
- A frame that acts for another runner is refused.
- `bun preflight` passes.

## Tests

1. "a runner credential opens the line of another runner"
2. "a removed runner keeps its open line"

## Files

New: `platform/access/line.ts`. Changed: the two default seams of `platform/hub/line.ts`, which hub copy issue 03 made. `platform/access/connections.ts` does not change.

## Dependencies

Issues 01, 04 and 07. Build it with hub copy issue 03, or just before it. Hub copy issue 03 depends on this one.
