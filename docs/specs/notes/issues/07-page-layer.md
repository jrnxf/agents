# The page layer, the Pick switch and the page anchor

Status: built in PR 606.

Wave 3. Spec: [notes on any output](../spec.md), sections 5.5 and 5.6 (step 3), rule 4, the owner's pick 7.4, spec section 1, item 4, and "done when" item 5.

## What

1. `web/public/notes-layer.js` (new, a build file of the app): the script that reports a text pick or an element pick by `postMessage`. A text pick keeps a quote of at most 500 characters, with 32 characters of context before and after. An element pick keeps the selector, the tag and the first 120 characters of the element text. A group pick lists at most 50 more selectors. A selector comes from an `id` or a stable `data-*` attribute first, then a path.
2. The page frame of issue 06 gives its nonce to the `<script>` tag of this file, in place of the fixture file.
3. A "Pick" switch in the header of the frame turns on the element pick. A text selection in the page needs no switch.
4. The app checks each message from the frame: its `source` is the frame's window, its shape fits the pick schema, and its fields fit the caps. A message that fails is dropped. The check must not trust `event.source` and `origin === "null"` alone, and a frame that loads a second time loses the channel.
5. The page anchor of spec section 5.5. `page.attachment` names the attachment id. `page.seq` and `page.block` name a diagram block. Count the fenced blocks with the same Markdown parser as the diagram renderer, and make `fencedBlock` of `runner/notes/prompt.ts` use that count too: its own count misses a fence indented 4 or more spaces in a list item.
6. A message from the frame may add a note to the tray. It never sends one.

## Why

Decision 0013 item 4 asks for a note on a part of a page (spec section 1, item 4). The page layer is the only script that runs in the frame (issue 06), so it is the only way a pick leaves the page. The app checks each message, because the page and its layer run in a frame that the agent wrote.

## Acceptance check

The security rule of the spec, word for word:

- "**No script of a page reaches the app.** A page frame never gets `allow-same-origin`. The page layer and the app talk only by `postMessage`, and the app checks each message."

Note 3 of the page frame boundary, spec section 5.5, word for word:

3. "**A message from the frame may add a note to the tray. It never sends one.** Only the owner's own action in the app sends a message. The app checks each message from the frame (rule 4)."

Checks:

- A test posts a send request from a page frame. The note goes to the tray, and no message is sent. ("Done when" item 5.)
- A message from a window other than the frame is dropped.
- A message with a field over its cap, or with a shape that does not fit the pick schema, is dropped.
- A text pick and an element pick each add a note with a page anchor and its copy.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. Browser test: "a send request from a page frame sends a message". Score 80: a page of the agent could send work in the owner's name, and only a real frame proves `postMessage` end to end.
2. "a pick message from another window adds a note"
3. "a pick message over its caps adds a note"

## Files

New: `web/public/notes-layer.js`, `web/src/components/notes/page-anchor.ts`, `web/src/components/notes/page-messages.ts` (the check of each message), the browser test in `e2e/`. Changed: `web/src/components/notes/page-frame.tsx` (the Pick switch and the layer script).

## Dependencies

Issues 01, 03 (the tray), 04 (the popover) and 06 (the frame). [Runner issue 09](../../runner/issues/09-attachment-store.md): `POST /v1/attachments` and `GET /v1/attachments/:id`, so a page can show at all. An agent page on a Mac also needs runner issue 11 (`chat.show`).
