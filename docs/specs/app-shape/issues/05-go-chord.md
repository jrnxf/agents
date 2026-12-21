# G then D swaps the views with no motion

Status: built in PR 381.
The desktop shell spec (section 5.15) replaced the chord with the palette and ⌘, for Settings. The `chord` helper stays in `web/src/lib/shortcut.ts`, with no caller.

Wave 3. Spec: [threads and the dashboard](../spec.md), 4.3 and question 6.8.

## What

1. Add a two-key chord to the shortcut module: a first key, then a second key within the time of question 6.8. Each key passes the checks of a one-key shortcut (no modifier, not in a field, no open layer).
2. `G` then `D` swaps the view. It opens the same page as the swap row.
3. The swap sets the "no motion" switch of issue 03, and it does not ask for a view transition.
4. Name the chord in `aria-keyshortcuts` on the swap row. Show it in the tooltip of the row if the row has one.
5. `G` alone does nothing. Another key after `G` cancels the chord and keeps its own meaning.

## Why

The owner may press the key many times a day, so it has no motion.

## Files

- `web/src/lib/shortcut.ts`: the chord.
- `web/src/components/shell.tsx`: the listener, beside the `N` key.

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Press `G` then `D`. The view swaps, and `document.getAnimations()` is empty in the same task.
2. Press `G` then `D` again. The first view comes back.
3. Type "gd" in the follow-up field of a thread. The text shows in the field, and the view stays.
4. Open the command menu and press `G` then `D`. The view stays.
5. Press `G`, wait 2s, press `D`. The view stays.
6. Press `G` then `N`. The new thread page opens, as `N` alone does.
7. `bun preflight` passes.

## Tests

One unit test of the chord in `web/src/lib/`, with a fake clock: "typing a word with g and d in a field swaps the view". It covers the field, the time limit and the cancel by another key. Keep it only if the chord is a pure function of key events and times.

## Dependencies

Issues 01 and 03. After issue 04, so the chord skips the cross-fade too.

## Time

About 20m.
