# The finding trigger

Wave 3. Spec: [findings](../spec.md), section 5.6.

## What

1. `finding({ kind, atCount, repositories? })` in `platform/define/triggers.ts`, exported from `@jrnxf/agents/define`. Agent validation accepts it.
2. A migration adds `finding` to the `runs.trigger_kind` CHECK, and the `finding_trigger_runs` table of spec section 5.6.
3. The report of the findings store queues one graphile-worker job for each agent whose trigger matches, in its own transaction, with the `job_key` `finding:<finding id>:<agent id>`.
4. A `finding` task checks the state of the finding and `finding_trigger_runs` again, then submits the run with the input of spec section 5.6. It records the run in `finding_trigger_runs` in the same transaction as the submit, so a crash starts no second run.
5. A reopen lets each agent start once more.
6. On an agent with a `workspace` and no fixed repository, the run works on the repository of the finding. A finding with no repository starts no run there, and the journal says why.
7. A `finding` run is unattended. A test holds that `isInteractive` is false for it.
8. `docs/agents.md`: add `finding()` to the Triggers section. SPEC.md 5.9 gets it.

## Why

The flake fixer and the dependency steward of the private project start on a repeat. A schedule that reads the list would make empty runs and act late (spec section 10, open point 1).

## Acceptance check

- The two bug tests below pass against a real Postgres with the graphile-worker schema.
- `bun preflight` passes.

## Tests

1. "a flake starts the fixer at each report after the third"
2. "a finding marked known in between still starts the fixer"

## Dependencies

The findings store and the findings tools.
