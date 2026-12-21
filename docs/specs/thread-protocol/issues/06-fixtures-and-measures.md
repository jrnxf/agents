# The fixtures and the measures

Status: built in PR 433.

The measurements set no time budget or size limit for an entry.

Wave 4. Spec: [thread protocol](../spec.md), sections 5.10, 7.4 and 9.

## What

1. A folder of fixtures, `tests/fixtures/protocol/` (outside `chat/`, so the package does not ship it), with valid and invalid messages as JSON lines: events, entries, commands, receipts and frames of the line of the runner. The name of each file says whether each line in it must pass or fail.
2. One test runs each line through the schemas (spec section 9, item 2). A client in another language can use the same files.
3. A fixture with an event type that version 1 does not know. A reader keeps and skips it, and its cursor moves on (spec section 9, item 5).
4. A script that measures the cost of the check on a replay of 5,000 entries, and the size of the largest event in the recordings under `tests/fixtures/sdk`. It prints both numbers. Put the numbers in the pull request. Set no budget and no size limit: question 7.4 waits for the owner.

## Why

The fixtures let a second client prove that it speaks the protocol. The two measures are the data that the owner asked for before any number is set.

## Acceptance check

- Each fixture passes or fails as its file name says.
- The script prints the two numbers.
- `bun preflight` passes.

## Tests

1. "a message that the schema must refuse passes"
2. "a reader stops at an event type that it does not know"

## Dependencies

Issues 01 to 05.
