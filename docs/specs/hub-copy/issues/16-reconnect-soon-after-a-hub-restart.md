# Reconnect soon after a hub restart

Status: not built. The build needs the owner's word: it changes spec section 5.3 ("The backoff") and the choice that it took from T3 Code in section 2.5.

Spec: [the hub copy and the mailbox](../spec.md), sections 2.5 and 5.3. Issue 04 built the backoff.

## What

1. The backoff resets at `welcome`, not after a line stays open for 60s.
2. The longest wait drops from 60s to 5s. The first wait stays 1s, it still doubles, and the jitter stays full.
3. A close with 4400 (`frame_invalid`) or 1013 (`busy`) does not reset the backoff, even after a `welcome`. So a hub that accepts a line and then closes it at once does not get a try each second.
4. Spec section 5.3 and issue 04 (item 5 and tests 4 and 5) change to match.

## Why

After a hub restart, a runner can wait up to 60s before it tries the line again. A runner can stay off the line that long after each deploy.

The rule today (`backoffDelay` and `makeBackoff` in `runner/hub/liveness.ts`): the wait is a random time from 0 up to min(60s, 1s·2^attempt), and the attempt count resets only after a line stays open for 60s from its `welcome`. Each try while the hub is down doubles the cap. After about 30s of downtime, the next wait can be up to 32s, and the cap reaches 60s after six tries. A line that drops again within 60s of an open keeps the higher count.

Measured in the hub-line test, on a Linux host, with a line open for less than 60s:

- The hub down 7-12s: the gap from the restart to the next open was 0.38-9.0s, median about 2.4s (20 runs).
- The hub down 25s more: the gap was 2.5-16.7s in the runs that passed, and 4 of 16 runs waited past 20s.

The downtime of a real deploy is not measured.

Comparable clients reset at the open, and two of three cap at 5s:

| Client | First wait | Longest wait | Jitter | Reset | Source |
|---|---|---|---|---|---|
| socket.io | 1000ms | 5000ms (`reconnectionDelayMax`) | 0.5 (`randomizationFactor`) | `backoff.reset()` in `onreconnect` and `onclose` | [client options](https://socket.io/docs/v4/client-options/), [manager.ts](https://github.com/socketio/socket.io/blob/main/packages/socket.io-client/lib/manager.ts) |
| Phoenix | 10ms | 5000ms, after the steps 10, 50, 100, 150, 200, 250, 500, 1000, 2000ms (`reconnectAfterMs`) | not read | `reconnectTimer.reset()` in `onConnOpen` | [socket.js](https://github.com/phoenixframework/phoenix/blob/main/assets/js/phoenix/socket.js) |
| gRPC | 1s, ×1.6 | 120s | ±20% | "when the SETTINGS frame is received" | [connection-backoff.md](https://github.com/grpc/grpc/blob/master/doc/connection-backoff.md) |
| T3 Code (the rule today) | not given | not given | jittered | "only after a connection stays up" | spec section 2.5 |

gRPC is the other end, with a cap of 120s. It still resets as soon as the server accepts the connection. The `welcome` of the hub is the same point: the hub accepted the credential. The 5s cap follows socket.io and Phoenix. A hub serves few runners, so a 5s cap with full jitter keeps its load low.

## Acceptance check

- After a hub restart, the runner opens the line again within 5s of the hub's start.
- A hub that closes each line with 4400 right after `welcome` gets tries at a growing interval, up to 5s, not a try each second.
- `bun preflight` passes.

## Tests

1. "the backoff resets at welcome" (it replaces "the backoff does not reset after a line stays open for 60s")
2. "a close with 4400 after welcome keeps the backoff"

Test 4 of issue 04, "the backoff grows past 60s", changes its numbers to the 5s cap.

## Files

Changed: `runner/hub/liveness.ts` (`BACKOFF_MAX_MS`, `BACKOFF_RESET_MS`, `makeBackoff`), `runner/hub/line.ts` (pass the close code to `backoff.closed`), `runner/hub/liveness.test.ts`, `docs/specs/hub-copy/spec.md` (section 5.3), `docs/specs/hub-copy/issues/04-line-client.md`.

## Dependencies

Issue 04 (PR 664).
