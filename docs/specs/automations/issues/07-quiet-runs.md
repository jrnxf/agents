# Quiet runs

Status: planned.

Wave 2. Spec: [automations](../spec.md), section 5.7.

## What

1. The tool `quiet` (a reason of at most 200 characters), served only in a turn that an automation with `quiet` started.
2. The runner writes an `automation.quiet` entry. At the end of the turn it raises the seen mark of the thread to the end of the log.
3. The summary of the thread says that its last turn was quiet. The hub sends no "Done" push for that turn (`platform/notify/thread-push.ts`).
4. The run tracker sets the outcome `quiet` with the reason as the detail.
5. A turn that failed or that asks the owner is never quiet.

## Why

A watch that runs each hour is useful only when it stays silent while nothing changed.

## Acceptance check

- The bug tests below pass.
- `bun preflight` passes.

## Tests

1. "a quiet run marks its thread unread"
2. "a quiet run sends a Done push"
3. "a failed run that called quiet shows as quiet"
4. "a thread of the owner gets the quiet tool"

## Dependencies

The run on a runner.
