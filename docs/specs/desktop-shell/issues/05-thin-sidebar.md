# The thin sidebar

Wave 3. Spec: [the desktop shell](../spec.md), sections 5.7, 5.15 and 5.20.

## What

1. The thin sidebar in `web/`, 232px wide, from the shared list of issue 04. It replaces the Threads and Dashboard panels of the app shape spec and the sections of the needs-you sidebar spec, as section 5.15 says.
2. The top row: the title "Threads", the muted line of counts ("1 need you" for each count), the buttons "Show the full list" and "Hide the sidebar".
3. The search row with `⌘K`, and the "New thread" icon button.
4. The "Needs you" row with its count badge. The filter itself is issue 07.
5. The groups by repository: the mark, the name, the count, and a fold. The fold state is local and kept per device.
6. The thin row: line 1 with the place ("Mac" or "Host"), the agent or branch, and the status of section 5.9. Line 2 with the title and the child count. The selected row has a 1.5px outline at 60% of the text color.
7. The foot: the "Workspace" row. Issue 09 puts the quota at its right, in the same row.
8. The Graphite tokens of section 5.20 on `:root`, with the dark values under the class `dark` that `web/src/lib/theme.ts` toggles today.
9. Skeleton rows in the shape of thin rows while the list loads. No "Loading..." text.
10. The routes of the table of section 5.15: `/overview` goes to `/agents`, and `/machine` goes to `/machines`. The new routes `/agents`, `/machines` and `/repositories` exist, with an empty screen until issue 09.

## Why

The sidebar is the first thing the owner sees. Round 12 of the mocks replaces the two views and the sections with groups by repository, the "Needs you" link and the Workspace foot.

## Acceptance check

- With the fake source of issue 04, a `chrome-devtools-axi` screenshot at 1512 × 945 in light and in dark matches the thin sidebar of round 12 of the mocks: the top row, the search row, the "Needs you" row, two repository groups, the foot.
- An archived thread and a thread in the state `ended` do not show.
- A slow fake source shows skeleton rows, and the first real rows take their place with no shift. A layout-shift trace through `chrome-devtools-axi` reads 0 for the sidebar.
- Each route of the table of section 5.15 opens what the table says. `/overview` lands on `/agents`.
- `bun preflight` passes.

## Tests

1. "the list jumps when the rows arrive"
2. "an ended thread stays in the sidebar"
3. "an old link to a moved route breaks"

A new browser test names its score from 1 to 100 in the pull request. Under 60, it is not added.

## Dependencies

Issue 04.
