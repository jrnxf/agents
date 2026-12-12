# The fire task

Wave 2. Spec: [reminders](../spec.md), section 4.5.

## What

1. A graphile-worker task `reminder`, registered in the task list of `platform/triggers/queue.ts`, in its own file `platform/triggers/reminder.ts`.
2. The push path, the wake path, the 12h catch-up window, the `missed` and `failed` states and their pushes, as in spec section 4.5.
3. The input check again at fire time, with the shared check function of the reminder store.
4. At most once: look for an existing run of this reminder before the submit.
5. The note block in front of run B's first message, in the exact shape of spec section 4.5, with run A's number and page link. Find the right place near `agent.prompt` in `platform/runtime/sdk-runner.ts`.
6. Update SPEC.md 5.9 (a new "Reminder" part, after "Manual") and 5.12 (the reminder push, the missed push and the failed push).

## Why

This is the part that acts at the set time. It must survive a restart and must never start two runs for one reminder.

## Acceptance check

- The bug tests below pass.
- A wake run has `trigger_kind = 'reminder'` and `trigger_detail.reminderId`.
- `bun preflight` passes.

## Tests

1. "a reminder fires twice after the service restarts during its fire"
2. "a wake starts a run days late after a long outage"
3. "a wake with an input that no longer fits starts a broken run"
4. "the note of a reminder reaches the phone"
5. "run B does not see the note"

## Dependencies

The reminder store.
