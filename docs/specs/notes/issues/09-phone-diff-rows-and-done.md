# Phone diff rows and the Done button

Status: built in PR 748, with option 2: a tap on a row opens a short sheet.

Follow-up of issue 05. Spec: [notes on any output](../spec.md), section 5.4, and issue 05 item 7 ("On the phone, a diff line takes a tap on its number").

## What

1. At 390px, the rows of a diff are 19.5px apart, so the button of a line number is 19.5px tall. A finger covers more than one row, so the owner can miss the line they want.
2. The Done button of the diff dialog is 53×28px on the phone.
3. On the phone, let a tap anywhere on a row pick its line, give each action on the pick a target of at least 44px, and give Done the same height.

## Why

Both targets are under the size that comparable products ask for: 44×44pt in the [Apple Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/accessibility), 48×48dp in [Material Design](https://m3.material.io/foundations/designing/structure), and 24×24px at least in [WCAG 2.2, 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).

A target that reaches into the next row does not fix it: the later row paints on top, so a tap at the bottom of one line picks the next one. Issue 05 removed that overlap for this reason.

## Options for the mock

1. Taller rows on the phone (44px), with the code at its normal size. Fewer lines show at a time.
2. Normal rows, and a tap on a line opens a sheet that picks the line and its side, with large targets.
3. Normal rows, and a long press starts the pick, as the text selection of the phone does.

The owner picked option 2 on the mock. A tap at any point of a row picks it, and a short sheet opens at the bottom with four 48px buttons: "Line above" and "Line below" move the pick, "Add next line" adds a line to it, and "Add a note" opens the field. A drag on the line numbers still picks a range, and the sheet opens on release. The sheet has no backdrop, so the rows above it take a tap. Done takes the `touch` size of Button, 48px tall.

The 24px ✕ of the dialog, the wrap and copy buttons, and the 28px buttons of the note popover are not in this issue.

## Acceptance check

- At 390px, each button of the sheet and Done measure at least 44px tall.
- A tap at any point inside a row picks that row, and never its neighbor.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Files

Changed: `web/src/components/notes/diff-gutter.tsx`, `web/src/components/notes/diff-surface.tsx`, `web/src/components/ui/drawer.tsx`. New: `web/src/components/notes/diff-sheet.tsx`, `e2e/diff-notes.spec.ts`, `e2e/support/diff-notes-harness.tsx`.

## Dependencies

Issue 05.
