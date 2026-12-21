# One live slot with one shape

Status: built in PR 313.

Wave 1. Spec: [a live run page that does not flicker or jump](../spec.md), 4.2 and rule 5.

## What

1. Make one component for the live activity of a run: thinking, a call whose input streams, and a call that runs. It has one height, one indent and one icon column. Only the icon and the text change.
2. Put it last in the timeline, after the summary line and the pinned calls of the newest section.
3. Replace the two "Thinking" rows in `web/src/components/chat/agent-message.tsx` (the one above the fold in `Section`, and the `pl-17` one after `Timeline` in `AgentMessage`) with this slot.
4. When thinking happens between the calls of one section, keep it in that section, so it does not split the section or change its order (Codex keeps reasoning inside an "Exploring" group).
5. If a height change cannot be avoided, animate it with `transform`, not with `height`. Check that the scroll stays at the bottom in Safari, which has no `overflow-anchor`.

## Why

"Thinking" showed above the summary line once and below it later. When a Bash row changed to "Thinking", the last line moved about 12px down and 7px right (spec 2.1). Apple: keep a progress indicator "in a consistent location", and do not switch between indicators of "different shapes and sizes". Ink, Gemini CLI, Aider and Codex all keep history first and the live item after it.

## Acceptance check

- In the fake service, the top edge and the left edge of the live slot do not move when it changes between thinking and a call. Measure with `getBoundingClientRect` in the browser.
- The summary line of a section does not move when its thinking starts or ends.
- The scroll stays at the bottom in WebKit and Chromium while the slot changes.
- `bun preflight` passes.

## Tests

1. "the last line jumps when thinking changes to a tool call" (a browser test; score it before you add it, as AGENTS.md asks)

## Dependencies

None. Issues 04, 05 and 06 build on this slot.
