# The page layer in the page frame

Status: not built.

Wave 3. Spec: [notes on any output](../spec.md), sections 5.5 and 5.6 (step 3), rule 4, the owner's pick 7.4, spec section 1, item 4, and "done when" items 4 and 5.

## What

1. First, the policy test. A browser test in Chromium and in WebKit renders a `srcdoc` frame with `sandbox="allow-scripts"` and no `allow-same-origin`, under the CSP of the app, with a CSP `meta` element and a fresh nonce at its top. It proves that the layer file with the nonce runs, and that each of these fails: an inline script of the page, a script file of the app origin with no nonce, and a read of `parent.document`. Build the rest only when it passes in both browsers.
2. `web/public/notes-layer.js` (new, a build file of the app): the script that reports a text pick or an element pick by `postMessage`. A text pick keeps a quote of at most 500 characters, with 32 characters of context before and after. An element pick keeps the selector, the tag and the first 120 characters of the element text. A group pick lists at most 50 more selectors. A selector comes from an `id` or a stable `data-*` attribute first, then a path.
3. The page frame of an agent page (`web/src/components/agent-html.tsx`, used by no screen today) puts the nonce `meta` element at the top of each `srcdoc`, and gives that nonce only to the `<script>` tag of the page layer.
4. A "Pick" switch in the header of the frame turns on the element pick. A text selection in the page needs no switch.
5. The app checks each message from the frame: its `source` is the frame's window, its shape fits the pick schema, and its fields fit the caps. A message that fails is dropped.
6. The page anchor of spec section 5.5. `page.attachment` names the attachment id. `page.seq` and `page.block` name a diagram block.
7. A message from the frame may add a note to the tray. It never sends one.

## Why

Decision 0013 item 4 asks for a note on a part of a page (spec section 1, item 4). The frame keeps an opaque origin, so no script in it has storage, cookies or a path to the app (the owner's pick 7.4). No browser was tested when the spec was written, so the policy test comes first.

## Acceptance check

The security rule of the spec, word for word:

- "**No script of a page reaches the app.** A page frame never gets `allow-same-origin`. The page layer and the app talk only by `postMessage`, and the app checks each message."

The three notes of the page frame boundary, spec section 5.5, word for word:

1. "**The opaque origin is the boundary, not the inherited `'self'`.** A `srcdoc` frame inherits `script-src 'self'`, and `'self'` passes any script file that the app origin serves. An agent attachment may later be one of those files. So the app puts a CSP `meta` element with a fresh nonce at the top of each `srcdoc`, and gives that nonce only to the `<script>` tag of the page layer. A script must then pass two policies: the inherited one and the nonce one."
2. "**The scripts of the page do not run.** The nonce blocks them. A chart or a diagram that draws with a script shows nothing. T3 Code and MCP Apps run the scripts of a page. Whether this app runs them is a product choice of its own, and this spec does not make it."
3. "**A message from the frame may add a note to the tray. It never sends one.** Only the owner's own action in the app sends a message. The app checks each message from the frame (rule 4)."

Checks:

- A browser test in Chromium and in WebKit shows that the page layer runs, and that an inline script of an agent page, a script file of the app origin with no nonce, and a read of `parent.document` all fail. ("Done when" item 4.)
- A test posts a send request from a page frame. The note goes to the tray, and no message is sent. ("Done when" item 5.)
- Each `srcdoc` gets a new nonce. Two frames never share one.
- A message from a window other than the frame is dropped.
- `bun preflight` passes, and `bun run test:desktop` passes.

## Tests

1. Browser test, Chromium and WebKit: "a script of an agent page runs in the page frame". Score 95: it guards the one security boundary of the spec, and only a real browser engine can prove a CSP and a sandbox.
2. Browser test: "a send request from a page frame sends a message". Score 80: a page of the agent could send work in the owner's name, and only a real frame proves `postMessage` end to end.
3. "a pick message from another window adds a note"
4. "two page frames share one nonce"

## Files

New: `web/public/notes-layer.js`, `web/src/components/notes/page-frame.tsx` (or a change in `web/src/components/agent-html.tsx`), `web/src/components/notes/page-anchor.ts`, browser tests in `e2e/`. Changed: the CSP of the app, if the frame needs it.

## Dependencies

Issues 01, 03 (the tray) and 04 (the popover). Runner issue 08: the part that serves `POST /v1/attachments` and `GET /v1/attachments/:id`, so a page can show at all. Issue 08 merged in PR 454, but its section "What it does not do" lists those two paths. No issue file builds them yet.
