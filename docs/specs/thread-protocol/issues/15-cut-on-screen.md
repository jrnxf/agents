# The size limit on the screens

Status: built in the pull request of the branch `feat/protocol-cut-on-screen`. The actions are in the thread view (`web/src/components/thread/`), not in the run page parts: the run page reads the service, which never cuts.

Wave 6. Spec: [thread protocol](../spec.md), section 5.15, and the owner's picks of 2026-12-21, second round (protocol question 7.4).

## What

1. "Show the whole output":
   - `chat/client/steps.ts` gives each step its cuts, with `cutsOf` of issue 08.
   - A tool output, a tool input or the text of a step with a cut shows "Show the whole output". It reads the file with `GET /v1/attachments/:id` from the source of the thread, and shows the whole text in place of the cut text.
   - The parts are `web/src/components/chat/chat-tool.tsx`, `call-detail.tsx`, `terminal-block.tsx` and `agent-message.tsx`.
   - While the file loads, the part keeps the cut text and shows a skeleton line in the shape of the text. It shows no "Loading" text.
   - A cut with `file: null` shows the cut text and no action.
2. "Send as a file":
   - The composer checks `messageFits` of issue 08 before it sends (`chat/client/composer.ts`, `web/src/components/thread/thread-composer.tsx`).
   - Over the limit, it offers "Send as a file". The text goes up as a file (`POST /v1/attachments`), and the message holds a reference to it.

## Why

Issue 08 keeps the whole value of a cut in a file, so nothing is lost. These parts let the owner read it, and send a long text that does not fit an entry (spec section 5.15). OpenCode and Claude Code give a long tool output as a file path with a preview.

## Acceptance check

- "Show the whole output" on the fixture of a 300 KiB output shows the whole text.
- A cut with `file: null` shows no action.
- A draft of 70 KiB offers "Send as a file". The sent message holds one attachment reference, and the runner accepts it.
- `bun preflight` passes.

## Tests

1. "a cut output never shows its whole text"
2. "a long draft is refused with no way to send it"

## Files

Changed: `chat/client/steps.ts`, `chat/client/composer.ts`, `web/src/components/chat/chat-tool.tsx`, `web/src/components/chat/call-detail.tsx`, `web/src/components/chat/terminal-block.tsx`, `web/src/components/chat/agent-message.tsx`, `web/src/components/thread/thread-composer.tsx`.

## Dependencies

Inside this spec: [issue 08](08-entry-limit.md), for `cut`, `cutsOf` and `messageFits`.

Across specs:

- Runner issue 09, for `GET /v1/attachments/:id` and `POST /v1/attachments`.
- Hub copy issue 10. The line sends the file of each cut to the hub as it sends the files of a message (spec section 5.23). Until then, "Show the whole output" works only from the runner.

## What it does not do

- The cut itself and the refusal of a long command: issue 08.
- A line for an event that the runner dropped (issue 08: nested more than 1,000 levels, or not JSON). `tool.input` has no field for a note, so the screen cannot yet say that an input was dropped: the tool row shows no input. A line needs a protocol field first.
