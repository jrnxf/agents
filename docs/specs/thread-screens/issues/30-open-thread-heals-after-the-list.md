# After a clock jump, the list can heal before the open thread

Status: fixed. Found in the review of PR 860.

The row does not read the wake of the list store. Its state label ("Failed" once a limit reset) reads the shared clock of the list cells (`useClockValue`, `web/src/lib/clock.ts`), which reads the time each second. So the open thread now passes a wake on that same clock: `useRunnerNow` reads the last wake that passed on it, and its own timer ticks the clock at the wake. A live tick of the view stays before a wake until the clock passes it. The view still checks a wake on the clock of the runner (browser time plus the offset), so with an offset the two still change that far apart, as before. The row has no offset to use.

Measured in the real UI (Vite dev build, fake thread source, the limit thread "Group the results by club", Playwright `page.clock.setSystemTime` 5s past the reset, which fires no timer), counted per animation frame:

| Build | Row and thread change in the same frame |
| --- | --- |
| main 28ed344b1 | 0 of 10 (up to 56 frames apart, either side first) |
| fix | 20 of 20 |

The list store keeps its own wake for the set that needs the owner (`armWake`). It is not part of the row label, so this fix does not touch it.

Spec: [the screens of a thread](../spec.md), section 5.3, the conversation (the limit line).

## What happens

A limit line shows until its reset time. After it, the thread list and the open thread change with no new entry. Each side checks the time on its own:

- The list arms a timer chain that checks at most each 1s and wakes once the reset time passed (`armWake`, `chat/client/threads/store.ts:373-387`).
- The open thread arms its own timer, and a `setInterval` that checks each 1s (`useRunnerNow`, `web/src/components/thread/thread-view.tsx:148-180`).

After a clock jump with no timer fire, the two checks run at different times within the second. So the list can change about 0.4s before the open thread. Both change within 1s. The review of PR 860 measured the gap.

## Why

For a moment the list and the open thread disagree on the state of the same thread.

## What to do

Have the open thread read the wake of the store, so both change in the same tick. Or have both read one shared clock.

## Acceptance check

- After a clock jump past a reset time, the list row and the open thread change in the same frame.
- `bun preflight` passes.

## Tests

No new test. The gap is under 1s, and a test of it waits on timer timing.

## Dependencies

None.

<!--
Sources of each fact:
- armWake: read, chat/client/threads/store.ts:369-387 on origin/main 78884c641.
- useRunnerNow and its interval: read, web/src/components/thread/thread-view.tsx:148-180 on origin/main 78884c641.
- The 0.4s gap: measured in the review of PR 860. Not measured here.
-->
