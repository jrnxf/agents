# The state check of a continue

Status: built in PR 425.
Parts are open. The check line goes to the service log, not the transcript, until a protocol event type exists. The live test of a cut session file is not done: spec section 2.3 still says "No data".

Wave 2. Spec: [retry a ticket from its workspace](../spec.md).

## What

1. Before the first model call of a continued ticket attempt, the service runs a fixed check in the sandbox:
   - It removes `.git/index.lock` when no process holds it.
   - It records `git status --porcelain` (at most 50 lines) and the size of the session file.
2. The result goes into the transcript as one service line, not as a tool call of the model.
3. When the fork fails before its first step, the attempt fails with "The session of attempt N could not resume. Retry it fresh."
4. Find out, in a live test with the real `claude`, how a session resumes when its last line is cut (a kill with signal 9 during a write). Record the result in the spec, section 2.3.

## Why

A memory kill can leave a half-written file, a stale lock or a cut session file (spec 3.3). No data shows how `claude` resumes such a session (spec 2.3).

## Acceptance check

- A continue in the fake service shows the check line before the first step.
- A continue whose workspace has a stale `.git/index.lock` goes on with no git error.
- The live test result is in the spec.
- `bun preflight` passes.

## Tests

Each test carries its bug name:

1. "a continue after a memory kill fails on a stale git lock"

## Dependencies

[The continue](01-continue-retry.md).

## State of the build

- Parts 1 and 3 are built. The check runs before the first model call of each continue. A failed check goes to the service log, and the run goes on.
- Part 2 waits on a decision. No service line type of the chat protocol fits a workspace state, so the transcript line needs a new event type in `chat/protocol/events.ts` and a row in the web transcript. Until then, the result goes to the service log as one line.
- Part 4 waits on a live `claude`: it needs a real `claude` and a session file with a cut last line.
