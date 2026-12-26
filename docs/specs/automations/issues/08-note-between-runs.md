# The note between runs

Status: planned.

Wave 2. Spec: [automations](../spec.md), section 5.8.

## What

1. The tool `note` (a text of at most 4,096 bytes), served in a turn that an automation started. A larger text fails with an error that names the size and the cap.
2. The runner writes an `automation.note` entry. The run tracker stores the text and its time on the automation.
3. The first message of the next run gets the block of spec section 5.8, after the prompt. With no note, no block.
4. `DELETE /v1/automations/:id/note` clears it.

## Why

A run with a fresh session has no memory. The note lets it report only what changed.

## Acceptance check

- The bug tests below pass.
- `bun preflight` passes.

## Tests

1. "the next run does not see the note"
2. "a cleared note comes back in the next run"
3. "a note of 5,000 bytes is cut with no error"

## Dependencies

The run on a runner.
