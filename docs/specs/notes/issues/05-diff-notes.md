# Diff notes with old line numbers

Status: built in PR 661. The diff of an Edit or a Write step opens under its row in the thread view. Its gutter takes notes in the unified and the split view, and its expand control opens the diffs of the turn in a dialog.

Wave 2. Spec: [notes on any output](../spec.md), sections 5.4 and 5.6 (step 2), decision 6 item 11, the owner's pick 7.5, and spec section 1, item 1.

## What

1. `DiffLine` in `chat/client/steps.ts` gains `oldLine` on each `same` and `removed` line. A line after a cut keeps `null`.
2. The diff anchor of spec section 5.4: `file`, `side`, an optional `startSide`, `start`, `end`, `source` (`{ seq }` for a tool step), and `lines` as diff text with `+` and `-` marks, at most 32,000 characters.
3. In a diff of a tool step, the owner clicks a line number. A shift click extends the range. An "Add note" button shows on the last line. It opens the popover of issue 04.
4. A range from a removed line to an added line sets `startSide: "old"` and `side: "new"`. When both ends are on one side, `startSide` is left out.
5. `file` is the path on the side of the end line. A renamed file keeps its new path when the range ends on an added line, and its old path when the range ends on a removed line. The copy shows both paths when they differ. A file outside the place keeps the absolute path that the tool call gave, and the log keeps it for good.
6. A selection whose end has no number on its side takes the nearest known number of that side.
7. On the phone, a diff line takes a tap on its number.

## Why

Each number is a true line of its file, so the agent can open it there. The numbers do not change when the view goes from unified to split (the owner's pick 7.5). The log keeps the numbers for good, so the anchor never stores a number that is not a line of its file.

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**A note never needs its target to be read.** The anchor holds a copy. The agent, the bubble and a hub copy read the note with no other entry and no file."

Checks:

- A range from a removed line to an added line stores a `start` that is a line of the old file and an `end` that is a line of the new file.
- A note on the same lines gives the same anchor in the unified and the split view.
- `bun preflight` passes.

## Tests

1. "a range from a removed line to an added line stores a start that is not a line of the old file"
2. "a removed line has no old line number"

## Files

Changed: `chat/client/steps.ts` (`DiffLine` at the `kind`, `text` and `line` fields), `web/src/components/chat/diff-block.tsx` (`DiffLineRow`). New: `web/src/components/notes/diff-anchor.ts`.

## Dependencies

Issues 01 and 04 (the popover).
