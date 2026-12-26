# The detail view

Status: planned.

Wave 4. Spec: [automations](../spec.md), section 5.15.

## What

1. The route `/automations/$id` in `web/src/routes/automation.tsx`, as the approved mock "Two columns".
2. The head: the name, the state with the next time, and Run now, Pause, Edit and a menu with Delete. Primary rightmost.
3. The left column: the summary sentence with the next three times, the settings as labelled lines, the prompt, and the note with its age, its size and Clear.
4. The right column: the run history, with the outcome words of spec section 5.11, the late mark, the one-line detail and a link to the thread. A quiet run looks calm.
5. The state "waits on you": the view leads with the ask and one filled button that opens the thread, and says that no new run starts while it waits.
6. The phone: the head with the two main controls, then the history as two-line rows.

## Why

The owner must see what an automation did while nobody watched.

## Acceptance check

- The view matches its mock at desktop and phone width, light and dark.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "four missed times show as four rows"

## Dependencies

The API. The run on a runner.
