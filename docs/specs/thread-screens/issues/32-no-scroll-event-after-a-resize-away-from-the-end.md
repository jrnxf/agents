# A resize away from the end gives the scroller no scroll event

Status: open. Measure first. Found in a follow-up list. Not built.

Spec: [the screens of a thread](../spec.md), section 5.3, the conversation.

## What happens

The conversation is a message scroller of `@shadcn/react` 0.3.1 (`package.json:131`, with the patch at `package.json:199`). The scroller records its scroll place on each scroll event.

`web/src/components/ai/conversation.tsx:168` watches the content with a `ResizeObserver`. When the content changes size while the view is at the end, it sets `scrollTop` (`conversation.tsx:176`), and the browser sends a scroll event. When the view is away from the end, it sets nothing, so no scroll event fires. The scroller then keeps the place it recorded before the resize.

An earlier probe on a bare page measured this in the library: a padding change of the content gave no scroll event, and the next prepend moved the first visible message 8px. Nobody has measured it in the app.

## Why

When the place is old, a page of older messages that loads above can move the message the owner reads.

## What to do

1. Measure first. In a long thread, scroll up, change the height of the content (a fold that opens, a card that grows), then load an older page. Record how far the first visible message moves.
2. If it moves, send one scroll event on the viewport after a resize away from the end, so the scroller records the place again.

## Acceptance check

- The measure of step 1 is written down here.
- If the fix lands: the first visible message does not move when an older page loads after a resize.
- `bun preflight` passes.

## Tests

Score a browser test after the measure, by `docs/testing.md`. Under 60, do not add it.

## Dependencies

None.

<!--
Sources of each fact:
- The ResizeObserver and the scrollTop write: read, web/src/components/ai/conversation.tsx:155-186 on origin/main 294fad052.
- The library version and the patch: read, package.json:131 and :199 on origin/main 294fad052.
- The bare-page probe (8px on a padding change): a note of 2026-12-24 on @shadcn/react 0.3.1. Not run again here.
- Found in a follow-up list, read again on origin/main 164722353.
-->
