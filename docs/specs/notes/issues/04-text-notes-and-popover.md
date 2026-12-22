# Text notes and the note popover

Status: built in PR 581, with two gaps:

- Item 2, tool output: the thread view shows no tool output yet, so it offers no note. A note on it waits for a view that shows it.
- Item 8, the phone menu: no web API adds an item to the text menu of iOS or Android. A long press selects text, and an "Add note" button shows under the selection, as Medium's mobile web does.

Wave 2. Spec: [notes on any output](../spec.md), sections 5.3 and 5.6, decisions 6 items 2, 3, 6 and 7, and spec section 1, item 1.

## What

1. `web/src/components/notes/` (new): the "Add note" button, the note popover, and the text anchor.
2. The owner selects text in an answer, in a thinking block, or in the output of a tool. An "Add note" button shows beside the end of the selection.
3. The popover has a field and the first line of the copy. Enter adds the note to the tray. Cmd and Enter adds it and sends the message with all its notes. Escape closes it with no note. A click on a chip of the tray opens the popover to edit its note. The popover uses Base UI.
4. The text anchor of spec section 5.3: the `seq` of the entry, UTF-16 offsets in the stored Markdown source, the quote (at most 8,000 characters), and up to 32 characters before and after.
5. The app maps the DOM selection to the source with the source position of each Markdown node, as `web/src/components/review/markdown-view.tsx` does with lines. Where the map fails, as in a table cell, the app keeps the quote and the nearest node bounds.
6. The selection stays marked in the output while its note is in the tray.
7. A note on the owner's own message is not offered.
8. On the phone, a long press selects text, and the menu gains "Add note".

## Why

The owner selects a sentence in an answer and writes a note on it (spec section 1, item 1). Offsets in the stored source stay true, because that text never changes (thread protocol, rule 5). The quote, the prefix and the suffix still find the place where the map fails.

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**A note never needs its target to be read.** The anchor holds a copy. The agent, the bubble and a hub copy read the note with no other entry and no file."

Checks:

- A selection in rendered Markdown with bold text, a link and inline code gives offsets whose slice of the stored source holds the selected words.
- A selection in a table cell keeps the quote and the nearest node bounds.
- No "Add note" shows on a selection in the owner's own message.
- `bun preflight` passes.

## Tests

1. "a selection across bold text gives offsets of the rendered text, not the source"
2. "a selection in a table cell gives no anchor"

## Files

New: `web/src/components/notes/add-note-button.tsx`, `web/src/components/notes/note-popover.tsx`, `web/src/components/notes/text-anchor.ts`. Changed: `web/src/components/ai/markdown.tsx` (the source position of each node), `web/src/components/thread/thread-turn.tsx` (the selection in an answer, in thinking and in tool output).

## Dependencies

Issues 01 and 03 (the tray that Enter adds to).
