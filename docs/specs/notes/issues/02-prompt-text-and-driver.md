# The prompt text of the notes and the driver

Status: built in PR 570.

Wave 1. Spec: [notes on any output](../spec.md), section 5.8, rule 2, decisions 6 items 1, 3 and 4, and "done when" items 1 and 6.

## What

1. `runner/notes/prompt.ts` (new): a pure function that makes the notes block of spec section 5.8 from a list of notes.
   - The text of the message comes first. The block comes after it: `<notes count="n">`, one `<note>` for each, with `n` from 1.
   - A `diff` note gives the file, the side and the lines, and `start-side` when the two ends differ.
   - A `text` note gives the turn and the kind of entry (`answer`, `thinking` or `tool output`, with the tool name).
   - A `page` note gives the page name, the selector, and the quote or the label. A group pick lists its other selectors.
   - A note with no comment gives `<comment/>`.
   - The function escapes `<` and `>` in each copy and each comment.
2. The Claude driver sends the text and the block, at the start of a turn (`begin` in `runner/drivers/claude/driver.ts`) and in a steer.
3. The runner makes the block at the hand-off to the driver, and stores none of it. A message with notes and no text still gets the block.
4. At the hand-off, the runner reads the parts of each attribute that the anchor does not hold:
   - The turn of a `text` note: the turn of the entry `seq`, from the log.
   - The tool name of a `tool output` note: the tool entry `seq`, from the log.
   - The page name of a `page` note: the name in the attachment record of `page.attachment`, or the fenced block `page.block` of the entry `page.seq`.
   - When the runner cannot find one (a log that lost the entry, or an attachment with no record), it leaves that attribute out and gives `seq="…"` or `attachment="…"` in its place. The note still holds its copy, so the agent still reads the part (rule 1).
5. This issue changes the Claude driver only. The drivers spec owns the text of the Codex and ACP drivers. Spec section 5.8 says that they get the same block.

## Why

The agent gets each note with its place and its selected part (spec section 1, item 1). The block is not stored, so its form can change in the runner alone (decision 6 item 1). A payload in a copy or a comment must not close a tag and forge a note (spec section 5.8).

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**The text of a message stays as the owner wrote it.** The runner makes the prompt text of the notes at the hand-off to the driver. It stores none of it."
- Spec section 5.8: "The runner escapes `<` and `>` in each copy and each comment, so a payload cannot close a tag and forge a note."

Checks:

- A test sends a note whose comment holds `</note>`, and the agent text holds it escaped. ("Done when" item 6.)
- The owner's scenario of spec section 1, item 1 passes against the fake driver: one text note and one diff note in one send, and the agent text holds both, with the place and the selected part of each. ("Done when" item 1, for this item.)
- The `user.message` in the log holds the text as the owner wrote it, with no block.
- A `text` note whose entry is not in the log gives `seq` in place of `turn`, and still holds its copy.
- `bun preflight` passes.

## Tests

1. "a comment that holds </note> closes the tag and forges a note"
2. "the notes block is stored in the log"
3. "a note whose entry is gone loses its copy in the block"

## Files

New: `runner/notes/prompt.ts`. Changed: `runner/drivers/claude/driver.ts` (`begin` and the steer), `runner/drivers/claude/input.ts`.

The thread tools issue 10 puts its reference block in `runner/tools/references.ts`, at the same hand-off. If it has landed, add the notes block beside it, after the reference block. If it has not, leave a single place where both blocks join, and say so in the pull request.

## Dependencies

Issue 01.
