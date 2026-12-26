# The thread tools

Status: planned.

Wave 3. Spec: [automations](../spec.md), section 5.12.

## What

1. The tool server `automations` in `runner/tools/`, with the tools of spec section 5.12. It is served only when the runner is paired with a hub.
2. A new optional field on the draft of a message: the IANA time zone of the device. Each app sets it. Update the protocol spec.
3. The tools take the zone of the owner message of the turn. With none, they fail with the sentence of spec section 5.12. They never read the clock of the machine.
4. The tools call the API with the runner credential (`runner/hub/`).
5. The mode of a new automation is at most the mode of the thread (`runner/tools/modes.ts`).
6. Each act writes an `automation.link` entry with the fields after it, and for a change the fields before it.
7. The server text of spec section 5.12: when to remind, when to automate, and to change an earlier one in place of a second one.

## Why

This is the sentence flow. It designs out the wrong zone and the twin.

## Acceptance check

- The bug tests below pass.
- In a real thread, the sentence of the spec gives one reminder, and "make it evenings" changes it.
- `bun preflight` passes.

## Tests

1. "a sentence in a thread on a UTC machine makes a UTC reminder"
2. "a later sentence makes a twin"
3. "a thread in a narrow mode makes an automation in a wider mode"
4. "a thread with no hub offers the automation tools"

## Dependencies

The API.
