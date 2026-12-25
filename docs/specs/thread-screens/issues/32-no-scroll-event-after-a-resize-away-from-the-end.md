# Some resizes away from the end give the scroller no scroll event

Status: open. Found in a follow-up list. Measure first. Not built.

Spec: [the screens of a thread](../spec.md), section 5.3, the conversation.

## What happens

The conversation is a message scroller of `@shadcn/react` 0.3.1 (`package.json:131`, with the patch at `package.json:199`). The scroller records its scroll place on each scroll event, and after each change to its list of children. Its resize handler does not record the place. On a prepend of older messages, it puts the first visible message back at the place it recorded.

`web/src/components/ai/conversation.tsx:168` watches the content with a `ResizeObserver`. It sets `scrollTop` only when three things hold: the view was at the end, it follows the end, and no spacer shows (`conversation.tsx:174-176`). That write sends a scroll event, unless `scrollTop` already has that value.

Away from the end, the browser often sends a scroll event anyway. The scroller keeps CSS scroll anchoring on there, so when content above the reading place changes size, the browser moves `scrollTop` and fires a scroll event. A shrink that clamps `scrollTop` fires one too.

The gap is where the browser does not anchor. One case is a padding change on a parent of the reading place, such as the top padding of the content (`pt-5` and `md:pt-6` in `COLUMN`, `web/src/components/thread/thread-view.tsx:480`), which changes at the `md` width.

A bare-page probe of 2026-12-24 (not committed) measured the library case: a padding change of the content gave no scroll event, and the next prepend moved the first visible message 8px, in Chromium, WebKit and Firefox. One scroll event on the viewport brought the move to 0px. Nobody has measured it in the app.

## Why

When the place is old, a page of older messages that loads above can move the message the owner reads.

## What to do

1. Measure first. In a long thread, scroll up, then make a change that the browser does not anchor: change the window width across the `md` breakpoint, so the top padding of the content changes. Then load an older page, and record how far the first visible message moves. A fold that opens below the reading place moves nothing, and one above it gets a scroll event from anchoring, so neither proves the case.
2. If it moves, pick one fix:
   - Send one scroll event on the viewport after a resize away from the end, so the scroller records the place again.
   - Add one line to the existing patch, so `handleResize` records the place. This fixes the cause in the library, and it covers the run page, which uses the same `useEndInFrame` (`conversation.tsx:143`).

   I recommend the patch line, because it fixes both pages in one place. The probe measured only the scroll event (0px).
3. The probe found a library bug that is not filed upstream yet. File it with the measure.

## Acceptance check

- The measure of step 1 is written down here.
- If the fix lands: the first visible message does not move when an older page loads after a width change across `md`.
- `bun preflight` passes.

## Tests

Score a browser test after the measure, by `docs/testing.md`. Under 60, do not add it.

## Dependencies

None.

<!--
Sources of each fact:
- The ResizeObserver, its three conditions and the scrollTop write: read, web/src/components/ai/conversation.tsx:155-186 and :143 on origin/main 294fad052.
- The library version and the patch: read, package.json:131 and :199 on origin/main 294fad052.
- When the scroller records its place, and the scroll anchoring away from the end: read, the patched @shadcn/react 0.3.1 dist/message-scroller/index.js, in the review of this issue.
- The content padding: read, web/src/components/thread/thread-view.tsx:480 on origin/main 294fad052.
- The bare-page probe (8px on a padding change, 0px with one scroll event): a probe of 2026-12-24, not committed. Not run again here.
- Found in a follow-up list, read again on origin/main 164722353.
-->
