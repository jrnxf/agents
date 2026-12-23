# The notes in the bubble and the click to the target

Status: built, with four gaps:

- A diff note shows its full copy in place, as a gone target does: the thread view has no diff target yet. The click to it comes with issue 05.
- A page note shows its full copy in place too, until issue 07 gives the page a target that a click can follow.
- A text note on a step that the fold hides shows its full copy in place, with no click, while the fold is closed. The click does not open the fold.
- The bubble shows no attachments between the text and the notes: the runner serves no attachments yet (spec section 2.1).

Wave 3. Spec: [notes on any output](../spec.md), section 5.7 (after the send), rules 1 and 3, decision 6 item 12, spec section 1, items 2 and 5, and "done when" item 3.

## What

1. The bubble of a sent message shows the text, then the attachments, then a list of the notes. Each note shows its number, the place, the copy in two lines at most, and the comment.
2. The number is the `n` of the prompt text of issue 02.
3. A click on a note scrolls to the target and marks it for 2s.
4. When the target is gone (an entry outside the loaded range, a page that was not served), the note shows its full copy in place.
5. A note with an anchor kind that the app does not know shows its text and its copy.

## Why

The bubble shows each note of the message, and a click finds its target (spec section 1, item 2). A note never needs its target, so a gone target still shows the copy (rule 1).

## Acceptance check

The rules of the spec that this issue builds, word for word:

- "**A note never needs its target to be read.** The anchor holds a copy. The agent, the bubble and a hub copy read the note with no other entry and no file."
- "**The shape only grows.** A new anchor kind or a new field is optional (thread protocol, rule 7). A reader keeps an anchor of a kind that it does not know, and shows the note with its text and copy."

Checks:

- A test reads a log with an anchor kind of `"shape"`, and the bubble shows the note text and its copy. ("Done when" item 3.)
- A click on a text note and on a diff note scrolls to each target and marks it for 2s.
- A note whose entry is outside the loaded range shows its full copy.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "a note with an unknown anchor kind breaks the bubble"
2. "a note whose target is gone shows nothing"

## Files

Changed: `web/src/components/thread/thread-turn.tsx` (the owner's bubble renders `message.text` today, at about line 260), `chat/client/thread-turns.ts`. New: `web/src/components/notes/note-list.tsx`.

The hub copy issue 08 changes the owner's bubble too ("From your phone"). Merge the base before review.

## Dependencies

Issues 01, 04 and 05. Issue 07 for the click to a page target: it builds the page anchor that the click follows.
