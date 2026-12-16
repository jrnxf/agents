# The Needs you group pins to the top of the thread list

Wave 4. Spec: [threads and the dashboard](../spec.md), 4.1, 5.2 items 3 and 4.

## What

1. Add open handoff offers to `needsYouOf` in `platform/db/threads.ts` (with Drizzle), so a thread with an open offer needs the owner.
2. In the thread panel, show a "Needs you" group under the "New thread" row, then every other thread, newest first. A thread in the group does not show again below it.
3. Each row in the group says why: waits, failed or offers a handoff. A handoff row keeps the take and refuse buttons of today's "Waiting for you".
4. The group has no header and no space when it is empty.
5. A seen failed thread leaves the group with no layout shift.

## Files

- `platform/db/threads.ts`, `platform/db/threads.test.ts`
- `web/src/components/sidebar-panels.tsx`
- `web/src/components/home/waiting.tsx`: reuse its row parts, then remove it in issue 10

## Acceptance check

On a local build with the fake service, with `chrome-devtools-axi`:

1. Fake service: one waiting run, one failed run, one open handoff offer. All three show in the group, once each.
2. Open the failed thread, go back. It leaves the group.
3. `bun preflight` passes.

## Tests

Extend the needs-you test in `platform/db/threads.test.ts`: "an open handoff offer makes its thread need the owner". No browser test.

## Dependencies

Issue 02.

## Time

About 45m.
