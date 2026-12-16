# Known issues leaves the sidebar

Wave 4. Spec: [threads and the dashboard](../spec.md), 5.2 item 7.

## What

1. Remove Known issues from the screen list of the sidebar.
2. Keep the route `/known-issues`, the Overview line and an entry in the command menu.
3. `/known-issues` still shows the Dashboard view.

## Files

- `web/src/components/nav.ts`, `web/src/components/command-menu.tsx`

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. The sidebar has no Known issues row.
2. The command menu opens `/known-issues`, in the Dashboard view.
3. `bun preflight` passes.

## Tests

None.

## Dependencies

Issue 11.

## Time

About 15m.
