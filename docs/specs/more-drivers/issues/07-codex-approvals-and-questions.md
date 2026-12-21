# Codex approvals and questions

Wave 4. Spec: [more drivers](../spec.md), section 5.5.

## What

1. A command approval and a file change approval each become one `approval` event with four options: Allow (`allow_once`, `accept`), Allow for this session (`allow_always`, `acceptForSession`), Deny (`reject_once`, `decline`), Deny and stop (`reject_once`, `cancel`). The question is the reason of Codex, or "Codex wants to run `<command>`." The effect is the folder and the command, or the files with their change kinds.
2. `item/permissions/requestApproval` and `mcpServer/elicitation/request` get a decline, and a line in the log of the thread that says so.
3. `item/tool/requestUserInput` becomes one `question` event of version 2 (issue 03). The Codex question id goes in the `id` of the item. A question with no options is an item with an empty `options`. The driver maps each reply back by `id`: a label or a text is `answers: [value]`, a skip is an empty list.
4. A secret question (`isSecret`) never reaches the event or the store. The driver answers it with an empty list and writes "Codex asked for a secret. Type it in Codex CLI, not here."
5. A stop answers each open approval with `cancel` and each open question with an empty list.

All in `runner/drivers/codex/`.

## Why

An approval and a question must reach the owner, or the turn waits forever. The four answers are those of T3 Code (spec section 2.5). The secret rule is spec rule 6.

## Acceptance check

- A real Codex turn in the `auto` mode asks before a command that needs more than its sandbox (for example a network call), and "Allow" runs it in place.
- "Deny and stop" ends the turn.
- A fake question with no options shows a card with a text field, and the text reaches the fake app-server under its id.
- The thread log holds no text of a secret question.
- `bun preflight` passes.

## Tests

1. "an answer to a Codex question reaches the wrong question"
2. "a secret that Codex asks for is stored in the thread log"
3. "a stop leaves Codex waiting on an approval"

## Dependencies

Issues 03 and 06.
