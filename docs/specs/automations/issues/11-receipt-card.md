# The receipt card

Status: planned.

Wave 3. Spec: [automations](../spec.md), sections 5.12 and 5.15.

## What

1. The card of an `automation.link` entry in the thread view, as the approved mock "Receipt": a head (icon, name, state), then one labelled line for each fact: When, Next, Result, Mode, Runs on. The Next line is the heaviest, with its zone, then the two later times in a quieter weight.
2. The actions on the right of the footer: Delete, Pause, Edit. Edit opens a small editor that leads with the sentence field.
3. The reminder card: smaller, two facts, "A line here, and a push" and "No model runs".
4. A change: the new card strikes out the old value, and the earlier card of the same automation folds to one line that points at the new state.
5. The states: paused (with Resume), deleted (one quiet line with Undo), waits on you.
6. The card reads the live state from the service, and falls back to the fields of the entry.
7. The phone: the state moves under the name, and the actions are 44px tall.
8. A skeleton in the shape of the card while the live state loads. No sparkle icon.

## Why

Prose hid the wrong zone in the comparable tool. The receipt gives each fact its own line.

## Acceptance check

- The card matches its mock at desktop and phone width, light and dark.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a changed automation shows two cards that both look current"
2. "a receipt shows the next time with no zone"

## Dependencies

The thread tools.
