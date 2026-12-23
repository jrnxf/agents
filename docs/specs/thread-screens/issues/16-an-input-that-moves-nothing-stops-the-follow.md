# An owner input that moves nothing stops the follow

Status: open. Found in the review of PR 761.

Spec: [the screens of a thread](../spec.md), section 5.3 ("The scroll stays at the end while the owner is there, and stays put when the owner scrolled up").

## What

The conversation stops following the end when the owner gives an input that does not move the view up:

1. A wheel down, End or ArrowDown while the view is already at the end.
2. A wheel or ArrowUp on a short thread, before the conversation overflows.

After such an input, a reply that grows stays below the fold, although the owner never left the end.

## Evidence

- The review of PR 761 ran each input 3 times on the base and on the head of that PR. The follow stopped in 3 of 3 runs on both builds.
- The control run with no input followed in 3 of 3 runs.
- The likely cause: the intent handler of the scroller (`@shadcn/react`, and the copy in `web/src/components/ai/conversation.tsx`) counts any wheel, touch or scroll key as an intent to leave the end. It does not check that the view moved up.

## Proposed fix

Only an input that moves the view up stops the follow. An input that leaves the view at the end, or that cannot scroll, keeps it. This is the rule that PR 761 already uses for a press on the view.

Before the build, check what comparable products do (Claude Code, ChatGPT, the `use-stick-to-bottom` library) and cite it here.

## Acceptance check

- Each input of the list above, on the real Mac build, keeps the follow in 20 of 20 runs.
- A real upward input (a wheel, PageUp, ArrowUp or a thumb drag that moves the view up) still stops the follow on the first try, in 20 of 20 runs, so the fix does not make the follow sticky.
- `bun preflight` passes.

## Tests

None planned. Score a browser test before you add one, as AGENTS.md asks.

## Dependencies

PR 761 (it edits the same patch and the same handler).
