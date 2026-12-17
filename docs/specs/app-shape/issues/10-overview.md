# Home becomes a curated Overview

Wave 4. Spec: [threads and the dashboard](../spec.md), 5.2 items 1, 2 and 5.

## What

1. The Overview at `/overview` shows Fleet, Today, the Known issues line, and one line for each open ticket question that links to its ticket.
2. Remove Activity and "Waiting for you" from the page. Delete the dead code.
3. The ticket graph leaves the page (issue 11).
4. Each section keeps a skeleton in the shape of the final layout.

## Files

- `web/src/routes/home.tsx` (rename to `overview.tsx`), `web/src/components/home/`
- `web/src/app/skeletons.tsx`

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Fake service: one ticket question. The Overview shows its line, and a click opens the ticket.
2. No Activity, no "Waiting for you", no graph. Take one screenshot in each theme.
3. `bun preflight` passes.

## Tests

None.

## Dependencies

Issues 02 and 11.

## Time

About 35m.
