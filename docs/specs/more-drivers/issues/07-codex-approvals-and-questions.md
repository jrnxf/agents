# Codex approvals and questions

Wave 4. Spec: [more drivers](../spec.md), section 5.5.

Status: built on the branch `feat/codex-approvals`. Its PR waits for PR 559.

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

## What the build changed

- The line for the owner (a decline, a secret) is a tool step named "Codex" that failed, with the line as its output. No event type fits a plain line, and rule 5 adds none. The runner log gets the same line.
- A question counts as secret unless its `isSecret` is `false`. A missing or odd value never shows the question.
- A question that does not fit the card (more than four questions or options, the same text or id twice) gets an empty list for each question, and a line.
- A card that closes with no answer (the end of the turn, a stop of the host) answers `cancel`. "Deny and stop" also stops the turn as a stop does: the interrupt goes out, and the process ends if Codex does not end the turn in 5s.
- The old v1 methods `execCommandApproval` and `applyPatchApproval` get the v1 deny, `{ "denied": { "rejection": … } }`, and a line.
- The real check (Codex CLI 0.167.1, `auto` mode): Codex asked before `curl`, "Allow" ran it in place, and "Deny and stop" ended the next turn. Codex starts the command item before it asks, so the card has the step of the call. A real file change approval was not seen: the model answered in text and did not call `apply_patch`.
