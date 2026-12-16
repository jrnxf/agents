# A Tickets screen holds the ticket graph

Wave 4. Spec: [threads and the dashboard](../spec.md), 5.2 item 6.

## What

1. Add the Tickets screen at `/tickets` in the Dashboard view, with the full ticket graph of today's Home.
2. Add it to the screen list and the "Go to" group of the command menu, in the row that Known issues gives up.
3. Keep the graph's loader, skeleton and error state.

## Files

- `web/src/router.tsx`, `web/src/routes/`, `web/src/components/home/tickets.tsx` (move it)
- `web/src/components/nav.ts`, `web/src/components/command-menu.tsx`

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Open `/tickets`. The graph shows as on today's Home. Compare one screenshot with `main`.
2. Reload: the Dashboard view shows.
3. `bun preflight` passes.

## Tests

None.

## Dependencies

Issue 02.

## Time

About 30m.
