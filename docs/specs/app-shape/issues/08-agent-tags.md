# Thread rows show two lines with a colored agent tag

Wave 4. Spec: [threads and the dashboard](../spec.md), 4.1, 5.2 items 3 and 8.

## What

1. A thread row has two lines: the title and its status or age, then the agent tag in the mono face.
2. Add an optional `color` field to `defineAgent` in `platform/define/agent.ts`: a hue from 0 to 359. Pass it through the API to the thread item.
3. With no field, the hue is a hash of the agent id (FNV-1a mod 360).
4. The tag reads in light and dark mode (see the round 4 mock: `oklch(0.45 0.12 h)` on `oklch(0.92 0.05 h)`, dark `oklch(0.82 0.1 h)` on `oklch(0.32 0.06 h)`).
5. The skeleton rows take the two-line height, with no layout shift.

## Files

- `platform/define/agent.ts`, `platform/http/api-types.ts`, the route of `GET /api/threads`
- `web/src/components/sidebar-panels.tsx`, `web/src/app/skeletons.tsx`

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Fake service: two agents, one with a `color` field. Each tag shows its color in both themes.
2. The list loads with no layout shift.
3. `bun preflight` passes.

## Tests

None. The hash is a pure function with no named bug.

## Dependencies

Issue 07.

## Time

About 35m.
