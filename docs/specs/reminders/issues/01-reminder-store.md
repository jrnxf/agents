# The reminder store

Wave 1. Spec: [reminders](../spec.md), sections 4.1, 4.2 and 4.4.

## What

1. A migration with the `reminders` table of spec section 4.1, its CHECK constraints and its two indexes. Take a number above every migration on `main`.
2. The same migration adds `reminder` to the `runs.trigger_kind` CHECK.
3. The Drizzle table in `platform/db/schema.ts`, and query functions in `platform/db/reminders.ts`: set, move, cancel, get, list for the screens, and count pending for one agent.
4. Set, move and cancel each run in one transaction with their graphile-worker call (`add_job` or `remove_job`), as in spec section 4.4. The raw SQL call carries an `agents/no-raw-sql` disable comment with its reason.
5. The `reminder()` trigger in `platform/define/triggers.ts`, with an optional zod `input`, exported from `@jrnxf/agents/define`. Agent validation accepts it.
6. One shared check function for a set: the time, the text, the URL, the note, the agent and its `reminder()` input. The tool, the API and the fire task all use it.
7. `reminder` is a valid run trigger kind in `platform/db/runs.ts`. A test holds that `isInteractive` is false for it.

## Why

The three later tasks all need the row, the job and the check. The transaction makes the row and its job agree after any crash (spec fact 3).

## Acceptance check

- The three bug tests below pass against a real Postgres with the graphile-worker schema.
- `bun preflight` passes.
- `docs/agents.md` documents `reminder()` in its Triggers section.

## Tests

1. "a reminder is lost when the service stops between the row and its job"
2. "a cancelled reminder still fires"
3. "a moved reminder fires at its old time"

## Dependencies

None.
