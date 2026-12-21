# The copy rules and the contract test

Status: built in PR 431.

The contract tests cover the copy rules. The hub still needs to store and serve the copy.

Wave 3. Spec: [thread protocol](../spec.md), section 5.7.

## What

1. A schema and a type for each frame of the line of the runner in spec section 5.7: `hello`, `welcome`, `index`, `want`, `entries`, `ack`, `state`, `watch`, `delta`, `snapshot`, `command`, `receipt`, `gone`, `ping`, `pong`.
2. The rules of the copy as pure functions:
   - Store an entry only when its `seq` is one more than the last `seq` of the copy, with the same log id. Else ask again with `want`.
   - Ignore an entry that the copy holds already when it is equal. When it differs, or when the log id differs, drop the copy of that thread and take the log from 1.
   - Accept entries only for a thread whose owner is the runner of the line.
   - A batch has at most 500 entries and at most 1 MB.
3. One contract test with no socket, as `platform/runtime/runner-contract.ts` does for the runners of today. A log of at least three turns goes to a second reader in batches, with a drop in the middle and a command from the mailbox between. The copy equals the log at the end (spec section 9, item 3).

## Why

Decision 0007 rests on one rule: one writer, and a copy that follows. The owner picked a build that proves the copy early (section 6, item 4). These rules are the same over a WebSocket or over HTTP, so question 7.1 does not change them.

## Acceptance check

- The contract test passes.
- `bun preflight` passes.

## Tests

1. "a copy that missed a batch holds a log with a hole"
2. "a runner that built its log again leaves an old copy on the hub"
3. "a runner writes entries into a thread of another runner"

## Dependencies

Issue 03 (the entry) and issue 04 (the mailbox states).
