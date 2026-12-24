# The line client of the runner

Status: built in PR 664.

Wave 2. Spec: [the hub copy and the mailbox](../spec.md), sections 5.2 (the close codes and what the runner then does), 5.3 and 5.4, rule 3, and decisions 6.2 items 2 and 3. Sign-in: [sign-in and pairing](../../sign-in/spec.md), section 5.8.

## What

1. `runner/hub/line.ts`: the runner reads `hub.json` (sign-in issue 09) and opens `GET /v1/runner/line` with the `WebSocket` of Bun and `Authorization: Bearer <agr_…>`.
2. After each connect, it sends `hello` with `versions`, then `index`. The copy rules do the rest (protocol section 5.7). It sends a batch only after a `want` or an `ack`.
3. The runner calls the check of the hub id in `welcome` (sign-in issue 13).
4. Liveness, in `runner/hub/liveness.ts`, with the numbers in one file:
   - A `ping` frame each 20s.
   - When no frame came for 45s, it closes the socket with `terminate()` and connects again.
   - A timer each 5s. When the wall clock moved 15s more than the timer, the Mac slept. The runner closes the line and connects at once, with no backoff.
5. The backoff: 1s, then double, at most 5s, with full jitter (each wait from 0 up to the cap of its step). It resets at `welcome`, for a line that stays open 5s from its `welcome`. A close with 4400 or 1013 keeps it (issue 16).
6. What stops the tries: 4401, 4403, 4426, and a 401 on the upgrade. The runner shows the reason in `GET /v1/hub`. 4426 shows "Update the runner". A `welcome` with a version that the runner does not speak shows "Update the hub", and so does a `welcome` with no hub id (`checkWelcome` of sign-in issue 13 says "stop" for it).
7. 4409 stops the tries from that line only. 4400 and 1001 connect again with the backoff.
8. `PUT /v1/hub` of the sign-in issue 09 opens the line. `DELETE /v1/hub` closes it.
9. A `machine` frame each 60s (issue 01): live turns, CPU, memory, free disk.
10. The `seen` frame (protocol section 5.16, protocol issue 09). The runner sends `seen` when its mark grows. On a `seen` from the hub, it raises `seen_seq` with `raiseSeen`. A runner mark is never limited by the hub copy. Only a phone mark is.
11. A 403 `forbidden` on the upgrade of the line is the peer rule of the guard, not a removal. The runner does not show "The hub removed this Mac" for it.

## Why

A Mac sleeps, and a socket that died in a sleep gives no close event (protocol question 7.1). So each side checks the other (spec section 5.3). The backoff follows T3 Code. A wake reconnects in about 5s, not 45s.

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**The copy never blocks a turn.** The runner writes its log first. The line sends later."

The security rules of the sign-in spec that the client carries, word for word:

- "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."
- Sign-in spec section 5.8: "A runner that reads another id than the one in `hub.json` closes the line and reports `refused` with `hub_mismatch`."

Checks:

- A test runs a real runner line against a real hub with Postgres. It copies a log of three turns, drops the line in the middle, restarts the hub, and the copy equals the log. ("Done when" item 1.)
- A test sleeps the clock of the runner by 10m. The runner reconnects within 6s of the wake, and no command repeats. ("Done when" item 2.)
- A turn of the runner never waits for the line: a test holds the socket and the turn ends on time.
- `bun preflight` passes.

## Tests

One fake-clock test for each number of spec section 5.3, as the spec asks:

1. "the runner sends no ping for 20s"
2. "a line with no frame for 45s stays open"
3. "a wake waits for the backoff"
4. "the backoff grows to 5s"
5. "the backoff resets at welcome" (issue 16)
6. "a runner that gets 4426 tries again"

## Files

New: `runner/hub/line.ts`, `runner/hub/liveness.ts`. Changed: `runner/main.ts` (start the line when `hub.json` exists), `runner/server/server.ts` (the line state in `GET /v1/hub`), `runner/core/core.ts` (the batches read the log).

## Dependencies

Issues 01, 02 and 03. Sign-in issues 09 (`hub.json`) and 13 (the check of the hub id).

The hub sends its id as `hub` in `welcome` (the welcome hub id follow-up of sign-in issue 12, built). The check of sign-in issue 13 refuses a line whose `welcome` names another hub.
