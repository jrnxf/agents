# The findings store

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
