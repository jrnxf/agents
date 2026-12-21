# The order menu and the stack

Status: built in PR 398.
The desktop shell spec (section 5.15) replaced the order menu and the stack with groups by repository and the "Needs you" filter (PR 466).

Wave 2, beside issue 03. Spec: [the Needs you sidebar](../spec.md), 4.1 and 4.4.

## What

1. A pure view model, `web/src/api/sidebar-view.ts`, that takes the loaded rows and gives the rows to draw.
2. The order: by what the owner does (Answer, then Offer, then Failed), by agent, by repository, or newest first. The default is by what the owner does.
3. The stack: the rows of one repository, one branch and one state show as one row with a count. Rows with no repository stack in one "No repository" group when the order is by repository.
4. The cap: six Needs you rows, then "Show N more".
5. The order menu in the top row, in the place that issue 01 left. It hides in the Dashboard view.
6. The choice stays in `localStorage`. Wrap each read and write in `try`, and fall back to the default.
7. "Dismiss all N" on a stack, in its menu. It does the write of each row.

## Why

Repeats on one branch fill the list with the same line. The owner picks how to scan the list.

## What the build changed

- The order menu also holds "Stack repeats", on by default, as the mock has it. The order and the stack choice share one stored value.
- A thread with no repository stacks on its agent and how its run started, so a nightly agent that fails each night shows one row.
- When the order is by repository, the rows with no repository sit together after every repository.
- The cap counts rows, so a stack of three takes one of the six places. "Show fewer" folds the list again.
- The menu of a stack has one item, "Dismiss all N". It shows on a stack of offers or failures, not on answers. It does the writes that exist now: `POST /api/threads/:chain/seen` for a failure and `POST /api/runs/:id/handoff/dismiss` for an offer. Issue 03 adds `POST /api/threads/:chain/settle`: swap the body of `useDismissNeeds` in `web/src/api/queries.ts` to it. Issue 04 moves the item to the row menu of every row.
- In the Dashboard view the order menu keeps its place, hidden, so Search does not change width at a swap.

## Files

- `web/src/api/sidebar-view.ts` and its test.
- `web/src/components/sidebar-panels.tsx`: the menu, the stack row and "Show N more".

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Seed three failures on one branch and one on another. The first three show as one row with "3". The fourth shows alone.
2. Seed eight Needs you threads. Six show, then "Show 2 more". A click shows the rest, with no jump of the rows above.
3. Change the order, reload. The order stays.
4. Open the Dashboard view. The order menu is gone, and the top row does not shift.
5. Light and dark, desktop width and the narrow sheet.
6. `bun preflight` passes.

## Tests

1. Unit, `web/src/api/sidebar-view.test.ts`: "two failures on different branches stack into one row".

## Dependencies

Issue 01, for the `need` and `where` fields and the top row.

## Time

About 1h.
