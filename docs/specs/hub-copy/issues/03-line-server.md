# The line server

Status: in review as a pull request (branch `feat/hub-line-server`).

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
10. The `seen` frame (protocol section 5.16, protocol issue 09). On a `seen` from the runner, and on the `seenSeq` of each `index` summary, the hub keeps the larger mark in `thread_seen` (`takeRunnerSeen`). When a device raises the mark on the hub, and after each `index` for each thread whose mark is larger on the hub, the hub sends `seen`. A runner mark is never limited by the hub copy. Only a phone mark is.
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
- A message over 4 MB closes the line. (Bun 1.4.3 ends it with 1009 or 1006: see below.)
- A runner of version 1 works on a hub that speaks 1 and 2. A runner that speaks only 3 gets 4426. ("Done when" item 4.)
- `bun preflight` passes.

## Tests

1. "a second line of the same runner leaves two lines open"
2. "a frame before welcome changes the copy"
3. "a runner that speaks only 3 gets a welcome"
4. "a state seq too large for the hub closes the line"
5. "an entry at that is not a whole number closes the line"
6. "the runner that lost the race for a new thread gets watch"

## Files

New: `platform/hub/line.ts`, a fake runner of the line under `platform/hub/`. Changed: `platform/http/server.ts` (the `websocket` part of `Bun.serve`), `platform/http/router.ts` (the line path and its mark for a runner credential, from sign-in issue 04).

## Dependencies

Issues 01 and 02. Sign-in issues 01, 04 and 12 (the credential, the proof and the checks of the line on the hub).

## What changed in the build

- **Two seams for the sign-in issues.** `LineCheck` in `platform/hub/line.ts` checks the `hello` against the credential that proved the upgrade, and answers ok or a close code. Its default (`defaultLineCheck`) asks for a runner credential whose runner id is the runner id of `hello`, else 4403. Sign-in issue 12 sets its own check there. `JoinConnections` joins each open line to the map from credential id to connections, with a close that ends the line with 4401. Its default holds nothing, because no code removes a credential in the hub process yet. Sign-in issue 07 sets its map there. Neither change touches a caller.
- **The route context.** `RouteContext` gets `credential`, the whole checked credential (id, kind and runner id), beside `credentialId`. `RouteContext.server` is `Bun.Server<unknown>`, so the line route can upgrade with the data of its socket.
- **1009 can be 1006 on Bun.** Bun 1.4.3 sends 1009 to a line that sends a message over `maxPayloadLength`, and ends the socket at once. The runner sees 1009 when the close frame comes first and 1006 when the end comes first. Alone, the Bun client saw 1006 in 21 of 21 runs. In the full test suite it saw 1009 once. The runner treats both as each other drop: it connects again with the backoff.
- **A stop sends 1001 itself.** `server.stop(true)` of Bun ends each socket with 1006. The server closes each line with 1001 first, and waits up to 1s for the closes.
- **The `seen` frame.** Protocol issue 09 (PR 579) built the `seen` frame and `seenSeq`. The line takes both from it. The hub keeps a mark of the runner with `takeRunnerSeen` of `platform/db/copy.ts`, with no limit by the copy: the runner limited it by its log, and the copy can lag that log. `raiseSeen` of the same file limits a write of a device of the hub (the phone) by the copy, for issue 05. `takeRunnerSeen` refuses a mark above 2147483647 (`thread_seen.seq` is a Postgres `integer`) and a mark for the copy of another runner. The line skips a refused mark with one log line and stays open for the other threads.
- **One bad thread never closes the line.** A value that its column cannot hold gets a refusal code and one log line, and the line stays open for the other threads of the runner. Each cap is `PG_INTEGER_MAX` (2147483647) of `platform/db/copy.ts`, or a safe integer:
  - `thread_copies.state_seq`: `copyState` refuses a `state` with a larger `seq` (`copy_seq_too_large`).
  - `thread_entries.seq` and `thread_copies.seq`: `copyEntries` refuses a batch with a larger entry `seq` (`copy_seq_too_large`).
  - `thread_entries.at` (a `bigint`): `copyEntries` refuses a batch with an `at` that is not a safe integer, such as `1.5` or `1e300` (`copy_entry_time_invalid`). Only the copy of that thread stops. The zod schema of `at` stays `z.number()`, so the frame stays valid.
  - `thread_seen.seq`: `takeRunnerSeen` refuses a larger mark (`copy_seen_too_large`).
  - `thread_entries.turn` and `thread_entries.type` (`text`): `copyEntries` refuses a batch with U+0000 in either, which Postgres refuses in text (`copy_entry_text_invalid`). The event is a `json` column, which keeps U+0000 as the escape `\u0000`, so it needs no check.
  - `thread_copies.log_id` (`text`): `copyIndex` refuses an item, and `copyEntries` a batch, whose log id holds U+0000 (`copy_entry_text_invalid`).
  - `hub_runners.name` (`text`): the hub drops U+0000 from the name of a `hello` where it cuts the name to 200 characters.
  - `hub_runners.version` needs no cap: the hub picks the version from its own range.
- **A race for a new thread.** Two runners can index the same new thread at once. Both read no row, and the insert of one wins. `copyIndex` inserts with `returning`. When no row comes back, it reads the row and refuses (`copy_not_owner`) when another runner owns it. So the line takes the owner of the database, and never sends `watch` or `seen` to the runner that lost.
- **The limits of a line.** A socket with no `welcome` 10s after its open closes with 4408 `hello_timeout`, so one credential cannot hold many sockets. More than 32 frames that wait to be read close the line with 1013 `busy` ("Try Again Later" of the IANA registry). The hub logs at most 100 causes for each line. It cuts a runner name to 200 characters, and skips a `machine` frame over 16 KB. An upgrade while the hub stops gets 503.
- **The last use of the credential.** The guard writes it at the upgrade. The line writes it again with `heard_at`, at most once a minute, so a line that stays up for 30 days keeps its credential.
- **Frames after `hello`.** The hub reads the frames of a line one at a time, in order. So a frame that the runner sends right after its `hello`, before it gets `welcome`, comes after that `welcome` and is taken. A first frame that is not `hello` closes the line with 4400.
- **Ownership on the line.** A delta, a snapshot or a `seen` passes only from the line of the runner that owns the thread, as the `index` frames that the copy took show it. The copy store refuses the other frames of a thread that the runner does not own. The hub logs each refusal once for each line.
- **The versions of the hub.** The line speaks the versions of `GET /v1/info` (`PROTOCOL_VERSION` only) by default. The tests use a hub that speaks 1 and 2.
- **A failure of the hub.** A frame that fails in the hub (a database error) closes the line with 1011. The runner connects again with the backoff.
- **Left for later issues.** `watch` and `sendSeen` wait for issue 05 to call them. `sendCommand` (it holds commands from a `-1` until `drain`) and `onReady` wait for issue 07, which takes the `receipt` frames too. The hub writes the last `machine` frame on `hub_runners`.
- **The tests**, in `platform/hub/line.test.ts`, each named for its bug: the copy of three turns (751 entries, two batches), the second line, a frame before `welcome`, a bad frame after it, the versions, a credential of another runner, an upgrade with no credential or a device credential, a message over 4 MB, a watch, a seen mark of another runner's thread, the seen mark of the hub after a reconnect, the stop, a mark of the runner past the copy, a mark too large for the hub, a state `seq` too large for the hub, an entry `at` that is not a whole number, the race for a new thread, a line open for 30 days, a socket with no `hello`, and a full frame queue.
