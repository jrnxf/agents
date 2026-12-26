# The Automations page

Status: planned.

Wave 4. Spec: [automations](../spec.md), section 5.15.

## What

1. The route `/automations` in `web/src/routes/automations.tsx`, with the stable id `automations`.
2. The layout of the approved mock: the sentence field with its label, the suggestions as a two by two grid with "See all 11", then the list in one card.
3. A row: an icon, the name, the schedule in words with the repository, and the state on the right. A row that waits sorts first, with "Waits on you 2h" and an outline Open button. A failed last run shows in the destructive color. A paused row has Resume. A reminder row is lighter.
4. The row menu: Run now, Pause, Edit, Delete.
5. The count line: "5 of 20 active", and "reminders have no cap".
6. The empty state: the field and the suggestions carry the page, and one line teaches the sentence in a thread.
7. The walk of the mock: typed, understood, created. After Enter the preview becomes the receipt, the field is empty with the focus, and the list gets the new row with a quiet New mark.
8. With no hub: the one line of spec section 5.18.
9. The phone layout: one column, rows with two lines, the field on top. Skeletons in the shape of the page.

## Why

This is the home of automations, and the place where the owner makes one with words.

## Acceptance check

- The page matches its mock at desktop and phone width, light and dark.
- `bun preflight` and `bun run test:desktop` pass.

## Tests

1. "a row that waits on the owner sits under the fold"

## Dependencies

The API. The sentence draft.
