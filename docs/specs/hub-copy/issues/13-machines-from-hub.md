# Machines reads the runners from the hub

Status: not built.

Wave 5. Spec: [the hub copy and the mailbox](../spec.md), sections 5.4 ("Update this Mac"), 5.8 (Machines), 5.12 and 5.13 (the `machine` frame).

## What

1. `GET /v1/runners`: each runner with `id`, `name`, `version`, `open`, `heardAt`, `removed`, `threads` (the count of copies), `waiting`, and `machine` or null.
2. The hub keeps the last `machine` frame of each runner in `hub_runners.machine`.
3. The Machines cards read `GET /v1/runners`: each runner, its version, line open, last heard, and live turns, CPU, memory and disk from the last `machine` frame.
4. The card of a runner whose line is closed shows "2 messages wait", and a link to each thread.
5. The card shows "Update this Mac" while its runner speaks less than the highest version of the hub.
6. A line that closes (the Mac sleeps) does not wake a stream or bump `change`, so phones show `owner.open: true` until the next write. On a close, bump `change` of each copy of that runner, so the list streams send `owner.open: false`.

## Why

The phone and a browser see each Mac from the hub, with no line to the Mac (spec section 5.12). The desktop shell spec owns the Machines screen. This issue adds the source of its runner cards.

## Acceptance check

- A runner card shows the numbers of the last `machine` frame, and "Last heard 2m ago" when its line is closed.
- "2 messages wait" equals the count of `waiting` rows of that runner.
- Each time in the UI has no space between the number and the unit.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. "the waiting count of a runner card counts commands of another runner"

## Files

Changed: `platform/http/routes/` (a runners route beside the access paths), `platform/hub/line.ts` (store the `machine` frame), `platform/db/copy.ts`, `web/src/routes/machines.tsx`, `web/src/api/machine-view.ts`.

The sign-in issue 08 adds "Pair a machine" and "Remove from the hub" to the same screen. Merge the base before review.

## Dependencies

Issues 01, 03 and 07. Sign-in issue 08.
