# The service as a sender

Status: planned.

Wave 2. Spec: [automations](../spec.md), section 5.4.

## What

1. A new kind of `from` in `chat/protocol/schema.ts`: `{ kind: "automation", automation, name, run }`. An older reader keeps it as an unknown kind (protocol rule 7). Update the protocol spec in the same pull request.
2. The mailbox takes a command from the service with no device. Add one function for it beside the store of today, with the same order and cap rules.
3. The runner writes the `from` of the command on the first message, as it does for a thread or the watch.
4. A message of an automation starts with one line that names it: `[From the automation "<name>", not the owner]`, in the shape of the heading of a thread message (`runner/queue/queue.ts`).

## Why

No service code sends a command today, and no sender kind names the service. Each run and each reminder line needs both.

## Acceptance check

- The bug tests below pass.
- The protocol proof test still passes, with the new kind in the schema proof.

## Tests

1. "a message of an automation reads as a message of the owner"
2. "an older hub drops the sender of an automation message"

## Dependencies

None.
