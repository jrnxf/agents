# The findings store

Status: built in PR 326.

Wave 1. Spec: [findings](../spec.md), sections 5.1 to 5.4.

## What

1. A migration with the `findings` and `finding_sightings` tables of spec section 5.2, their CHECK constraints and their indexes. The unique key is `(kind, repository, signature) NULLS NOT DISTINCT`. Take a number above every migration on `main` and on the open branches.
2. The Drizzle tables in `platform/db/schema.ts`, and query functions in `platform/db/findings.ts`: report, update, get one with its sightings, and list with the filters of spec section 5.8.
3. One check function for the parts of a key and a sighting: the kind, the repository, the fold of white space in the signature, the title, the pull request, the commit, the URL and the detail. The tools and the API use it.
4. Report runs the steps of spec section 5.3 in one transaction, with `SELECT ... FOR UPDATE` on the row. It returns the outcome `new`, `repeat` or `reopened`.
5. A second report from the same run returns the first sighting and changes nothing.
6. The cap of spec section 5.10: 200 `open` findings per kind and repository. At the cap, a new key fails with a clear error, and a repeat still counts.
7. The limits are constants in one file with no imports, so the web app can use them too (as `platform/tools/kv-limits.ts` does).

## Why

The tools, the push rule, the trigger and the screen all need the row, the sighting and the outcome. The transaction makes two runs at one time agree on one row.

## Acceptance check

- The three bug tests below pass against a real Postgres.
- `bun preflight` passes.

## Tests

1. "two runs that see the same fact at one time make two findings"
2. "a replayed report counts twice"
3. "a fixed finding that comes back stays fixed"

## Dependencies

None.

## Changes to the plan

1. The migration is `0070_findings.sql`. `main` already had 0067 to 0069. If another branch takes 0070 first, this one moves to the next number.
2. The check lives in `platform/findings/check.ts` and throws `FindingError`, as `platform/reminders/check.ts` throws `ReminderError`. The tools task turns it into a `ToolError`. The same file checks a change (`state`, `note`, `link`), so the tool and the API refuse the same things there too.
3. `reportFinding` returns `{ finding, sighting, replayed }`. The tools task makes the result of spec 5.3 from it.
4. The store does not queue the trigger jobs of spec 5.3 step 5. The finding trigger task adds them to the same transaction.
5. A sighting is deleted with its run (`ON DELETE CASCADE` on `run_id`), as `model_requests` and `workspaces` are. The count of the finding stays.
