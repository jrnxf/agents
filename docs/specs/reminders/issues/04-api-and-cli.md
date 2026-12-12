# The API and the CLI

Wave 2. Spec: [reminders](../spec.md), section 4.8.

## What

1. `platform/http/routes/reminders.ts` with the four routes of spec section 4.8, each with `acceptsRunsToken: true`, added to `defaultRoutes`.
2. The status codes of spec section 4.8.
3. `agents reminders add|list|move|cancel` in the CLI, next to `agents runs`, through the service client. It reuses the `at` parser of the remind tool, or the same rules. It imports no npm packages.
4. `--at` with no offset uses the time zone of the machine that runs the CLI. The CLI sends UTC.
5. The CLI usage text and `docs/agents.md` (or the CLI part of the README) describe the command.

## Why

The owner and Claude sessions set reminders from outside a run.

## Acceptance check

- The bug test below passes.
- `agents reminders add --at 2m --text test` against a local service makes a pending row and a job.
- `bun preflight` passes, with the no-packages test.

## Tests

1. "the CLI sets a reminder at the wrong hour"

## Dependencies

The reminder store. The remind tool if the `at` parser is shared; otherwise none.
