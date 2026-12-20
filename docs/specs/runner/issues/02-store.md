# The store

Wave 2. Spec: [the runner](../spec.md), sections 4 and 5.2. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.1 and 5.5.

## What

1. A module in `runner/store/` that opens one SQLite database through `bun:sqlite`, in WAL mode with `synchronous=FULL`. Write each query with Drizzle and its `bun-sqlite` driver (the `agents/no-raw-sql` rule). Its folder comes from an argument. The runner gives it the data folder of spec section 5.2. A test gives it a temporary folder.
2. The tables of spec section 5.2: `threads`, `entries`, `receipts`, `queued` and `driver`. A schema version in the database, and a step that creates the tables of version 1.
3. One write for one command (spec rule 2): a function that takes the entries, the receipt, the new queue and the driver data of one command, and writes them in one transaction. The store gives each entry its `seq`: the last `seq` of the thread plus one, with no gap. This is the append that the queue calls (spec rule 3).
4. The reads: the entries after a cursor, the whole log, the kept receipts of a thread, the queue of a thread, the driver data of a thread, and the list of threads with their last `seq`.
5. `thread.delete`: one transaction that removes each row of the thread.
6. A script that measures an append of 5,000 entries and a read after a cursor on them, with entries of the sizes in `tests/fixtures/protocol`. Put the numbers in the pull request.

## Why

Rule 1 of the protocol says that only the runner writes the log, and rule 6 says that the runner keeps each receipt for the life of the thread. The store keeps both on the Mac. One transaction for each command means that a crash never leaves entries with no receipt, so a retry never runs a command two times.

## Acceptance check

- An entry that the store gives back passes `entrySchema` of `chat/protocol/thread.ts`.
- A read after each cursor of a log of 5,000 entries gives the same entries as the whole log cut at that cursor (spec section 9, item 5).
- A transaction that does not commit leaves no entry, no receipt and no queue change (spec section 9, item 2).
- `bun preflight` passes.

## Tests

1. "a crash in the middle of a command keeps its entries and loses its receipt"
2. "two commands of one thread give the same seq"
3. "a read after a cursor of another log gives entries in place of a reset"
4. "a deleted thread leaves its receipts behind"

## Dependencies

None. The fixes of the queue (an append that owns `seq`) land in a separate pull request. This store gives that append.
