# The line server

Status: not built.

Wave 1. Spec: [the hub copy and the mailbox](../spec.md), sections 5.1, 5.2, 5.4 and 5.6, rules 2 and 3, and the owner's pick 6.1.1. Sign-in: [sign-in and pairing](../../sign-in/spec.md), section 5.8.

## What

1. `platform/hub/line.ts`: the line server. `GET /v1/runner/line` with `Upgrade: websocket`, served by the `websocket` part of `Bun.serve` in `platform/http/server.ts`.
2. Before the upgrade, the hub calls the check of the sign-in issue 12. A bad credential gets a 401 and no upgrade.
3. Each frame is one text message of JSON, one frame of `chat/protocol/line.ts`. `maxPayloadLength` is 4 MB. `idleTimeout` is 60.
4. The runner sends `hello` first. The hub checks the runner id (sign-in issue 12), picks the version (issue 01), and answers `welcome`, or closes. Each other frame before `welcome` closes the line with 4400.
5. A map of open lines by runner id. A new line of the same runner closes the old one with 4409. Each line joins the map of the sign-in spec from credential id to connections.
6. The hub reads the frames of one line in order, one at a time. Each frame that changes the store is one transaction of the copy store (issue 02). Then the hub sends `ack`.
7. Under backpressure (`send` gives -1), the hub sends no more `command` frames until `drain`.
8. The function that sends `watch` frames, in `platform/hub/line.ts`: `watched: true` when the first app stream of a thread opens on the hub, `false` when the last one closes. Deltas and snapshots pass from the line to the open streams. The hub stores none. This issue builds the function and tests it with the fake runner. Issue 05 calls it when an app stream opens or closes.
9. The close codes of spec section 5.2, each one at its cause: 4400 `frame_invalid` for a frame that fails its schema or comes before `welcome`, 4401 `signin_required` when the credential is removed while the line is open, 4403 `runner_mismatch`, 4409 `replaced`, 4426 `version_runner`, and 1001 when the hub stops for a restart.
10. The `seen` frame (protocol section 5.16, protocol issue 09). On a `seen` from the runner, the hub raises `thread_seen` with `raiseSeen`. When a device raises the mark on the hub, and after each `index` for each thread whose mark is larger on the hub, the hub sends `seen`.
11. A row in `hub_runners` for each runner that opens a line, with `opened_at` and `heard_at`.
12. A fake runner for tests that speaks the line.

## Why

One WebSocket that the runner opens, with JSON frames both ways, is the pick of the owner (spec section 6.1.1). Six of nine comparable products do the same. Bun has the server and the client.

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**One line for each runner.** A second line of the same runner closes the first."
- "**The copy never blocks a turn.** The runner writes its log first. The line sends later."

The security rules of the sign-in spec that the line carries, word for word:

- "**A runner credential holds the line of its own runner, and nothing else.** It reads no thread, sends no command and makes no pairing."
- Sign-in spec section 5.8: "The runner id of `hello` is the id bound to the credential. Else the hub closes the line with the code `runner_mismatch`."

Checks:

- A fake runner copies a log of three turns, and the copy equals the log.
- A second line of the same runner closes the first with 4409.
- A frame before `welcome` closes the line with 4400. A frame that fails its schema after `welcome` closes it with 4400 too.
- A stop of the hub closes each open line with 1001.
- A message over 4 MB closes the line with 1009.
- A runner of version 1 works on a hub that speaks 1 and 2. A runner that speaks only 3 gets 4426. ("Done when" item 4.)
- `bun preflight` passes.

## Tests

1. "a second line of the same runner leaves two lines open"
2. "a frame before welcome changes the copy"
3. "a runner that speaks only 3 gets a welcome"

## Files

New: `platform/hub/line.ts`, a fake runner of the line under `platform/hub/`. Changed: `platform/http/server.ts` (the `websocket` part of `Bun.serve`), `platform/http/router.ts` (the line path and its mark for a runner credential, from sign-in issue 04).

## Dependencies

Issues 01 and 02. Sign-in issues 01, 04 and 12 (the credential, the proof and the checks of the line on the hub).
