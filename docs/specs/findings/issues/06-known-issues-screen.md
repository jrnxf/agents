# The Known issues screen

Wave 3. Spec: [findings](../spec.md), section 5.8.

## What

1. `GET /api/findings`, `GET /api/findings/:id` and `PATCH /api/findings/:id`, each with `acceptsRunsToken: true`. A bad state or link answers 400, and an unknown id 404.
2. The screen at `/known-issues`, in `web/src/components/nav.ts` after Runs, and in the command menu.
3. The list, the filters, the order, the row, the panel and the actions of spec section 5.8. Times have no space (`3d ago`).
4. A row shows the handoff button of its newest sighting run when that offer is open.
5. The line "Known issues: 3 open" in the rail of Home, absent with none.
6. A skeleton in the final shape while the screen loads, and no layout shift.
7. SPEC.md 7 gets the screen. SPEC.md 19 gets the new plan for the wrong signature risk (spec section 5.11).

## Why

The owner decides from one list what is known, what is fixed and what needs work.

## Acceptance check

- The list logic is a view model in `web/src/api/` with a unit test of its order and its filters.
- On a local build with the fake service and a few seeded findings, the screen, the panel and each action work in light and dark mode, at phone and desktop width. Take one screenshot of each width.
- `bun preflight` passes.

## Tests

No bug test of its own. The view model test guards the order of the groups, which the owner reads first.

## Dependencies

The findings store, and the handoff task for item 4.
