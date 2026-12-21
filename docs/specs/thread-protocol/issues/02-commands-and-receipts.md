# The commands and the receipt

Status: built in PR 424.

The runner still requires a mode for `thread.create` and refuses attachments.

Wave 1. Spec: [thread protocol](../spec.md), section 5.5.

## What

1. A zod 4 schema and a type for each command of spec section 5.5: `thread.create`, `message.send`, `queue.remove`, `turn.cancel`, `turn.retry`, `approval.answer`, `option.set`, `thread.update`, `thread.delete`. Each has `{ id, thread, type }`. The sender makes the id, a UUID.
2. Leave out the `notes` field of `message.send`. The notes spec gives its shape.
3. The receipt: `{ command, state, reason?, seq? }`. `state` is `accepted` or `refused`. A refusal has a code and a message.
4. The rule of one effect, as a pure function with no I/O. It takes the receipts that a thread keeps and a new command, and it says one of: a new command, the same command again (give back the first receipt), or the same id with another body (refuse).
5. The refusals of spec section 5.5 that depend on a state, as a pure function: an `approval.answer` for an approval that has an answer already, and a `turn.cancel` for a turn that has ended.
6. `message.send` with `steer` or `interrupt` falls back to `auto` when no turn runs, as a pure function.

## Why

The owner's pick for the wire says: "A command carries an id, so a retry does not run twice." The runner, the hub and the mailbox all use these types. No runner exists yet, so the rules are pure functions that the runner build calls.

## Acceptance check

- The same command two times gives one effect and the same receipt. The same id with another body is refused (spec section 9, item 4).
- `bun preflight` passes.

## Tests

1. "a message sent again after a drop runs two times"
2. "a command that reuses an id with another body takes the first receipt"
3. "an old approval answer from the mailbox answers a new approval"

## Dependencies

None. It runs beside issue 01 and uses the same style of schema.
