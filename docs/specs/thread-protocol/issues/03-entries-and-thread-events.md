# The entry and the thread events

Status: built in PR 430.

The runner still has no history pages, `tail=` read or mid-step `snapshot`.

Wave 2. Spec: [thread protocol](../spec.md), sections 5.1 to 5.3.

## What

1. The entry: `{ seq, at, turn?, event }`, with its schema. `seq` starts at 1 and has no gap.
2. The log id, and the cursor as a log id and a `seq`. An app treats the cursor as text.
3. The new events `thread.start` and `thread.update`, with their schemas (spec section 5.2).
4. The new optional field `command` on `user.message`: the id of the command that sent it.
5. The new optional field `options` on `approval`: a list of `{ id, label, kind }`. The kind is `allow_once`, `allow_always`, `reject_once` or `reject_always`. With no list, the two answers of today stand.
6. The three fields that the hub adds to the state: `owner`, `copy` and `mailbox` (spec section 5.3). Types and schemas only.

## Why

Each later part reads and writes entries: the copy, the runner and the hub. The new fields are optional, so a reader of today ignores them (spec rule 7).

## Acceptance check

- An entry with a gap in `seq` fails the check of a log.
- The run page shows a host run as before.
- `bun preflight` passes.

## Tests

1. "a log with a gap in its numbers passes as whole"

## Dependencies

Issue 01 (the style of the schemas).
