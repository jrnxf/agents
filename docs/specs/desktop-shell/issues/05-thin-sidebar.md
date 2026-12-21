# The thin sidebar

Status: built in PR 466.

PR 498 added titles to runner summaries. Repository icons still need the hub copy.

Wave 4. Spec: [the desktop shell](../spec.md), sections 5.4, 5.7, 5.15 and 5.20.

## What

1. The thin sidebar in `web/`, 232px wide, from the shared list of issue 04. It replaces the Threads and Dashboard panels of the app shape spec and the sections of the needs-you sidebar spec, as section 5.15 says.
2. The browser build. Until the hub copy of threads exists, the browser build keeps reading the host threads from `/api/threads`, through the host-thread source of issue 04. It hides the runner parts: no runner source, no runner banner, no "Mac" rows. The web UI knows that it runs in the shell when the preload object exists (spec section 5.4).
3. The top row: the title "Threads", and the buttons "Show the full list" and "Hide the sidebar". The thin top row has no count line. Issue 06 builds it in the full list.
4. The search row with `⌘K`, and the "New thread" icon button.
5. The "Needs you" row with its count badge. The filter itself is issue 07.
6. The groups by repository: the mark, the name, the count, and a fold. The fold state is local and kept per device. The mark comes from the host API with a hub (spec section 5.3, item 7). With no hub, the mark component sends no request to `/api/repository-marks`, and shows the two letters and the hue of `markLetters` and `markHue`.
7. The thin row: line 1 with the place ("Mac" or "Host"), the provider and model, and the status of section 5.9. Line 2 with the title and the child count. A summary with no title shows "New thread" (spec section 5.7). The selected row has the `--sidebar-accent` background and a title of weight 500.
8. The foot: the "Workspace" row. Issue 09 puts the quota at its right, in the same row.
9. The Graphite tokens of section 5.20 on `:root`, `--sidebar-accent` among them, with the dark values under the class `dark` that `web/src/lib/theme.ts` toggles today.
10. Skeleton rows in the shape of thin rows while the list loads. No "Loading..." text.
11. The gap fields of section 5.24, added to the fixture summaries of the fake source of the thread screens (its issues 01 and 05). Those issues add the paths, not the gap fields. The last `result` with the `run.cancel` and the last card answer of its turn is one of them, so the checks of issues 04 and 07 can feed each case of the owner label.
12. The routes of the table of section 5.15: `/overview` goes to `/agents`, and `/machine` goes to `/machines`. The new routes `/agents`, `/machines` and `/repositories` exist, with an empty screen until issue 09.

## Why

The sidebar is the first thing the owner sees. The owner's mocks replace the two views and the sections with groups by repository, the "Needs you" link and the Workspace foot. The service serves no `/v1/threads` yet, so the browser app would lose its list if it read only the runner list (decision 0008).

## Acceptance check

- The fake source of the thread screens (its issues 01 and 05) serves fixture summaries with the gap fields of spec section 5.24. A `chrome-devtools-axi` screenshot of it at 1512 × 945, in light and in dark, matches the thin sidebar of the owner's mocks. The screenshot shows the top row, the search row, the "Needs you" row, two repository groups and the foot.
- A fixture summary with no title shows "New thread" on line 2.
- With no hub, each group header shows the two letters of its mark, and the network log of the window holds no request to `/api/repository-marks`.
- The selected row shows the `--sidebar-accent` background and a title of weight 500, with no outline.
- The browser build at `/`, served by the fake service, lists the host threads of today in their repository groups. It shows no runner banner and no "Mac" row.
- An archived thread and a thread in the state `ended` do not show.
- A slow fake source shows skeleton rows, and the first real rows take their place with no shift. A layout-shift trace through `chrome-devtools-axi` reads 0 for the sidebar.
- Each route of the table of section 5.15 opens its screen, or the empty screen of item 12. `/overview` lands on `/agents`.
- `bun preflight` passes.

## Tests

1. "the list jumps when the rows arrive"
2. "an ended thread stays in the sidebar"
3. "the browser app loses the host threads"
4. "an old link to a moved route breaks"

A new browser test names its score from 1 to 100 in the pull request. Under 60, it is not added.

## Dependencies

Issue 04. The thread screens issues 01 and 05, for the fake source and its list paths.
