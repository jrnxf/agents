# The sidebar gets two views and a swap row

Status: built in PR 366.
The desktop shell spec (section 5.15) later replaced this sidebar: PR 466 added the thin sidebar and the Workspace foot row.

Wave 1. Spec: [threads and the dashboard](../spec.md), 4.1 and 4.2.

## What

1. Split the sidebar into its fixed parts (logo, Search, foot) and two panels in one clipped area. The swap has no motion in this issue.
2. Add a pure function that gives the view of a path (spec 4.2). The settings path keeps the view that showed before.
3. The thread panel: a "New thread" row, then the thread list. The row opens the start dialog for now, as the plus button did. Remove the plus button from the logo row, and keep its `data-slot` and its key on the new row.
4. The thread list reads the thread feed with no grouping, newest first, first page. A row links to `/threads/<chain>`, shows the title, and at its right the status icon while the newest run runs or waits, else the abbreviated age (`2h`). The row of the open thread is active. A live run change already refreshes the feed.
5. While the list loads, show skeleton rows of the row height. An empty list shows one muted line.
6. The dashboard panel: the screens and the Agents list, unchanged.
7. The foot: the swap row above the Settings row. "Dashboard" with the waiting badge in the Threads view, "Threads" with the live count in the Dashboard view. It is a link, so a middle click works.
8. The panel that is off is `inert`, so the keyboard and a screen reader skip it.
9. The sheet of a narrow window shows the same sidebar.

## Why

This is the shape the owner picked. It ships alone: each page of today stays one or two clicks away.

## Files

- `web/src/components/shell.tsx`: the split. Move the panels to their own files if the file passes about 400 lines.
- `web/src/components/nav.ts`: the view of a path.
- `web/src/app/skeletons.tsx`: the skeleton rows, if they are shared.
- `e2e/manual-start.spec.ts`: the test clicks the "New thread" row and not the plus button.

## Open questions

Spec 6.3 (what the swap row opens), 6.4 and 6.5 (the two counts), 6.6 (the list). Build the recommendations unless the owner answered.

## Acceptance check

Run these on a local build with the fake service, with `chrome-devtools-axi`:

1. Open `/runs`. The dashboard panel shows, and the swap row reads "Threads".
2. Click the swap row. The thread panel shows, and the swap row reads "Dashboard".
3. Start a run of `ask-agent`. Its thread shows at the top of the list with a status icon, and the "Dashboard" row shows "1 waits".
4. Open that thread and reload. The Threads view shows, and its row is active.
5. Press Tab through the sidebar. Focus never lands in the panel that is off.
6. Throttle the network and reload. Skeleton rows show, no "Loading..." text shows, and the rows do not shift when the list comes.
7. At 600px wide, open the menu sheet and repeat steps 1 and 2.
8. Take one screenshot of each view, in the light and the dark theme. Compare the spacing with the sidebar of today.
9. `bun preflight` passes.

## Tests

1. One table test of the view of a path, in `web/src/components/` or `web/src/api/`: "a run link opens with the dashboard panel, so the open thread is not in the sidebar". Keep it only if the function has more than a list lookup, such as the settings rule.
2. No new browser test. The layout and the labels score under 60.

## Dependencies

None.

## Time

About 50m.
