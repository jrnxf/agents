# The fire task

Status: built in PR 276.
PRs 282 and 283 added the repository of a wake and sent the note only to the owner.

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
6. "a cancel during the fire still starts the run"
7. "a fire that fails on each try leaves the reminder pending for good"
8. "a wake for an agent with no fixed repository starts a run with no repository"

## Dependencies

The reminder store.

## Changes to the plan

1. At most once comes from one transaction, not from a lookup. The run of a wake and the `fired` mark commit together, under a lock of the reminder row (the `SubmitLock` of `executor.submit`). A crash before the commit stores neither. A retry after it finds the row fired. A cancel or a move waits for the lock, so a cancel during the fire starts no run. The lookup of spec 4.5 is not needed, and it would scan the runs table with no index.
2. A push is sent under the same lock. A crash after the send and before the commit sends the push again on the retry: a second push is better than none.
3. The task skips a row whose `fire_at` is more than 1 minute after now. A move while the old job runs adds a new job, and the new job fires the row.
4. A submit that the executor rejects (for example a missing env variable or no repository) ends the wake as `failed`, with a push. Two reasons can pass, so the job throws and the queue tries again: the service shuts down (`closed`), or GitHub did not answer (`unavailable`).
5. The queue tries a job 10 times, not 5: about 9h40m, inside the catch-up window. The last try ends the row as `failed` with the last error and a push, so a reminder never stays pending for good.
6. A push with no URL opens `/schedule`, the screen that gets the reminders section in task 05.
7. The note block puts the link to run A's page in a `run-page` attribute, and leaves it out when the service has no public origin. It writes `set-by="the owner"` when a person set the reminder, and `set-by="an earlier run that no longer exists"` when run A is gone. A `</reminder-note` in the note, in any case, is written as `<\/reminder-note`, so a note cannot end the block early.
8. A wake stores the repository of run B (migration 0065), so an agent with a workspace and no fixed repository can get one. The remind tool takes it from run A, and the model cannot set it. The API and the CLI (`--repository`) require it for such an agent, and refuse one that differs from a fixed repository. The fire task checks it again, as it checks the input: a mismatch ends the wake as `failed`. So the agent definition no longer refuses `reminder()` on such an agent (item 3 of the changes in the reminder store issue).
