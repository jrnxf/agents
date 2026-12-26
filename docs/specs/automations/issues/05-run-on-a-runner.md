# The run on a runner

Status: planned.

Wave 2. Spec: [automations](../spec.md), sections 5.4, 5.5 and 5.11.

## What

1. The act of a run: build the first message (the prompt, the note block, the quiet line) and send the command of the result place of spec section 5.4.
2. The new optional field `session: "fresh"` on `message.send`. The runner starts a new session of the provider for that turn in the same thread. Update the protocol spec. The service offers this result place only for a runner whose version knows the field.
3. A new thread of a run gets the title "<name>, <date>" and the stored thread id for `continue` and `fresh_session`.
4. The run tracker: after each write of the copy of a thread that a run uses, set the start from the receipt, the late mark, and the outcome from the end of the turn (`ran`, `failed`).
5. A thread that is gone: the next run starts a new one. An archived thread loses its archive mark.

## Why

This is where the clock meets the work: the service fires, and the runner that the owner named runs the thread.

## Acceptance check

- The bug tests below pass against the fake runner of the hub tests.
- A run on a real runner shows in the list with its title and its sender.
- `bun preflight` passes.

## Tests

1. "a fresh session run sees the turns of the run before it"
2. "a run on a deleted thread fails for ever"
3. "a late run shows as on time"
4. "a failed run shows as ran"

## Dependencies

The fire task. The service as a sender.
