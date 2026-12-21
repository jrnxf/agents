# The reminders screen

Status: built in PR 281.

Wave 3. Spec: [reminders](../spec.md), section 4.9.

## What

1. A "Reminders" section on the schedule screen (`web/src/routes/schedule.tsx`): the pending reminders with a cancel button, and the `missed` and `failed` ones of the last 7 days with their reasons.
2. A view model in `web/src/api/` that turns the API rows into what the section shows. A unit test covers its branches with real logic: the time left, and the states.
3. The run page of a reminder run says "Started by a reminder from run #N", with a link, and shows the note.
4. A skeleton in the final shape while the list loads. No "Loading" text. Times with no space (`2d`).
5. Use the query helpers in `web/src/api/queries.ts`. After a cancel, use `refresh()`, not a tanstack invalidate.

## Why

The owner must see what is pending and stop it.

## Acceptance check

- The view model test passes.
- One or two screenshots, desktop and phone width, with one pending and one missed reminder, in the pull request.
- `bun preflight` passes.

## Tests

The view model test only. No browser test: none scores 60 (`docs/testing.md`).

## Dependencies

The API and the CLI. The fire task, for the states to show.

## Changes to the plan

1. `ApiReminder` gets a `from` field: run A with its number, `"owner"`, or `"gone"`. The run page and the list use one shape, so a reminder of a deleted run never reads "Set by you".
2. The run detail (`GET /api/runs/:id`) gets a `reminder` field with the note and run A. Only the run page needs it, so `ApiRun` stays as it is.
3. The section of missed and failed reminders shows only when it has a row. Most weeks have none.
