# The swap row shows what needs the owner in the other view

Wave 4. Spec: [threads and the dashboard](../spec.md), 4.1, 5.2 items 4 and 5.

## What

1. In the Dashboard view, the "Threads" swap row shows the "Needs you" count ("3 need you"). With none, it shows the live dot and "2 live". With neither, no badge.
2. In the Threads view, the "Dashboard" swap row shows the open ticket questions ("1 question", "2 questions"). With none, no badge.
3. Use the badge and live dot styles of PR 367.

## Files

- `web/src/components/sidebar-panels.tsx`, `web/src/components/shell.tsx`
- `web/src/api/queries.ts`: the needs-you count and the ticket question count

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Fake service: one waiting run. The Threads row reads "1 needs you". Answer it. The row reads the live count.
2. One open ticket question. The Dashboard row reads "1 question".
3. `bun preflight` passes.

## Tests

None.

## Dependencies

Issues 07 and 11.

## Time

About 25m.
