# The wider question and protocol version 2

Status: built in PR 540.

Wave 1. Spec: [more drivers](../spec.md), sections 5.5, 5.12 and 7.6.

## What

1. In `chat/protocol/schema.ts`, `questionItemSchema` takes an optional `id` (a string) and 0 to 4 `options`. An item with no options must have `multiSelect: false`. Keep the unique label check.
2. `PROTOCOL_VERSION` becomes 2 in `chat/protocol/version.ts`. The runner gives `versions: {min: 2, max: 2}`. The client sends version 2.
3. `chat/protocol/question.ts`: the reply rules take an item with no options. Its only replies are `{text}` and `{skipped: true}`. A `{labels}` reply to it is refused.
4. The question card (`chat/client/question-card.ts`, `web/src/components/thread/question-card.tsx`) shows an item with no options as its question and a text field, with no rows. The number keys do nothing on it.
5. Update the thread protocol spec, section 5.10, with one line: version 2 widened the question item (link to this spec). In the thread screens spec, section 5.4, say that a question item may have no options, and then shows only its text field.

## Why

Codex can ask a question with no options. T3 Code and Orca show it as a text question. Version 1 refuses such an event, so this change takes version 2 (thread protocol spec section 5.10).

## Acceptance check

- A question event with an item of no options passes the schema, and the card shows a text field for it.
- A request with `Protocol-Version: 1` gets the "update the app" error from the runner.
- A stored log of version 1 reads with no change.
- `bun preflight` passes.

## Tests

1. "a question with no options cannot be answered in the app"
2. "an app of version 1 shows a blank thread on a runner of version 2"

## Dependencies

None. The question card of the thread screens build (its issue 11) must have landed, as it has.
