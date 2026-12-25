# A refused "Ask to fix" still jumps the conversation to the end

Status: open. Found in a follow-up list after PR 800. Low priority. Not built.

Spec: [the screens of a thread](../spec.md), section 5.3, the conversation.

## What happens

"Ask to fix" in the PR panel sends a message that asks the agent to fix a check. PR 800 made it scroll the conversation to the end, as a send from the composer does.

The panel calls `toEnd` before it sends the command (`web/src/components/thread/thread-panel.tsx:1113`). When the runner refuses the command, the panel shows the reason in its own failure line (`thread-panel.tsx:1122`, drawn at `:1209-1211`). The conversation gets no new message.

So after a refusal, the owner sits at the end of the conversation with nothing new there, and the place they read before is gone.

The composer also scrolls before the answer (`web/src/components/thread/thread-composer.tsx:532`). But its message shows at the end at once, in the sending state, so the jump lands on it.

## Why

A refused fix moves the owner away from what they read, and the result of the click shows in another place.

## What to do

Scroll to the end only when the command is accepted, or when the message shows in the conversation. Keep the scroll before the answer for an accepted send, so a slow answer does not delay it. Measure the gap between the click and the answer first, to pick between the two.

## Acceptance check

- A refused "Ask to fix" keeps the scroll place of the conversation.
- An accepted "Ask to fix" still ends with the new message in view, as the PR 800 probe measured (gap 0 in 10 of 10 runs).
- `bun preflight` passes.

## Tests

Score a browser test first, by `docs/testing.md`. Under 60, do not add it.

## Dependencies

None.

<!--
Sources of each fact:
- The scroll before the command and the failure line: read, web/src/components/thread/thread-panel.tsx:1109-1141 and :1209-1211 on origin/main 294fad052.
- The composer scroll: read, web/src/components/thread/thread-composer.tsx:518-534 on origin/main 294fad052.
- PR 800 made "Ask to fix" scroll to the end, and its probe result: the PR 800 body.
- Found in a follow-up list, read again on origin/main 164722353.
-->
