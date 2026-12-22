# The copy tables and the copy store

Status: not built.

Wave 1. Spec: [the hub copy and the mailbox](../spec.md), sections 5.5 and 5.6, rule 1, and the owner's pick 6.1.2.

## What

1. A migration in `platform/db/migrations/` with the six tables of spec section 5.5: `hub_runners`, `thread_copies`, `thread_entries`, `mailbox_commands`, `thread_seen` and `hub_files`. The tables go in `platform/db/schema.ts` too. One sequence gives `change`.
2. `platform/db/copy.ts`: the copy store, with Drizzle through `run()` of `platform/db/pool`.
   - It applies `followIndex`, `followEntries` and `nextBatch` of `chat/protocol/copy.ts`.
   - An `entries` frame is one transaction: insert the entries, set `seq`, set the gap fields, bump `change`.
   - A `reset` of a log deletes the rows of that thread and takes the log from 1, in one transaction.
   - `gone` sets `gone_at`, deletes the entries and keeps the copy row 30 days.
   - A `state` with a lower `seq` than the one held is dropped.
   - The gap fields: `latestEvent`, `lastResult`, `lastCardAnswer` and `limit`, worked out with `summaryFacts` of `chat/protocol` (protocol section 5.17, issue 10). `stateSince` is the `since` of the last `state` frame.
3. `platform/db/mailbox.ts`: the mailbox rows, moved by `moveMailbox` of `chat/protocol/mailbox.ts`. Issue 07 uses it.
4. The contract test of the protocol (`chat/protocol/copy.contract.test.ts`) runs against the real store with Postgres.
5. Measure the size in Postgres of 100 recorded turns, and write the number in the pull request (spec section 5.5).

## Why

One row for each entry lets `tail`, `history` and the cursor read a range of one index (spec section 6.1.2). The backup of the database covers it. The hub follows the same pure rules that the contract test proves, so the copy never leads (protocol rule 2).

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**The rules of the protocol hold.** One writer, the copy never leads, a reader can always continue, a sender can always retry (protocol section 4)."

Checks:

- The contract test passes against the real store.
- A write of a batch is one transaction. A test kills the write half way and the copy holds the old `seq`.
- Each query uses Drizzle. `bun run lint` finds no raw `.query()`.
- The migration name sorts after every migration on main at merge time. node-pg-migrate refuses one that sorts before an applied migration.
- `bun preflight` passes.

## Tests

1. "a batch that fails half way leaves a copy that leads the log"
2. "a reset of a log keeps the entries of the old log"
3. "an old state frame replaces a newer state"

## Files

New: a migration in `platform/db/migrations/`, `platform/db/copy.ts`, `platform/db/mailbox.ts`. Changed: `platform/db/schema.ts`, `chat/protocol/copy.contract.test.ts` (a second target: the real store).

The sign-in issue 01 adds a migration too. Whichever merges second renumbers its migration.

## Dependencies

None in this spec. The sign-in issues need not land first: the store has no route yet.
