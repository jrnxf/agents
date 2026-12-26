# The automation icon and the quiet row

Status: planned.

Wave 4. Spec: [automations](../spec.md), sections 5.7 and 5.15.

## What

1. The summary of a thread says which automation started it. The runner sets it from the `from` of the first message.
2. The thin sidebar, the full list and the phone home show the automation icon before the title of such a thread.
3. A thread whose last turn was quiet shows "Quiet" in place of the age, in the muted color, with no unread dot. It does not move up in the list.
4. A run that needs the owner sits in Needs you with its usual state word, and the icon.

## Why

The owner decided that the output of an automation is a thread in the list, like any thread. The icon says who started it.

## Acceptance check

- The rows match their mock.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a thread of an automation looks like a thread of the owner"
2. "a quiet run moves its thread to the top of the list"

## Dependencies

The service as a sender. Quiet runs.
