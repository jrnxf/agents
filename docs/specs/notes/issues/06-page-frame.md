# The page frame boundary

Status: built in PR 574.

Wave 3. Spec: [notes on any output](../spec.md), section 5.5 (the page frame boundary), rule 4, the owner's pick 7.4, and "done when" item 4.

## What

1. First, the policy test. A browser test in Chromium and in WebKit renders a `srcdoc` frame with `sandbox="allow-scripts"` and no `allow-same-origin`, under the CSP of the app, with a CSP `meta` element and a fresh nonce at its top. It proves that a script file with the nonce runs, and that each of these fails: an inline script of the page, a script file of the app origin with no nonce, and a read of `parent.document`. Build the rest only when it passes in both browsers.
2. The page frame of an agent page (`web/src/components/agent-html.tsx`, used by no screen today) gets `sandbox="allow-scripts"` and never `allow-same-origin`.
3. The frame puts the nonce `meta` element at the top of each `srcdoc`, with a new nonce for each `srcdoc`. It gives that nonce only to one `<script>` tag: the page layer. Until issue 07 lands, the tests use a fixture layer file that does nothing but report that it ran.

## Why

Decision 0013 item 4 asks for a note on a part of a page (spec section 1, item 4). The frame keeps an opaque origin, so no script in it has storage, cookies or a path to the app (the owner's pick 7.4). No browser was tested when the spec was written, so the policy test comes first, in its own pull request, before any pick code builds on it.

## Acceptance check

The security rule of the spec, word for word:

- "**No script of a page reaches the app.** A page frame never gets `allow-same-origin`. The page layer and the app talk only by `postMessage`, and the app checks each message."

Notes 1 and 2 of the page frame boundary, spec section 5.5, word for word:

1. "**The opaque origin is the boundary, not the inherited `'self'`.** A `srcdoc` frame inherits `script-src 'self'`, and `'self'` passes any script file that the app origin serves. An agent attachment may later be one of those files. So the app puts a CSP `meta` element with a fresh nonce at the top of each `srcdoc`, and gives that nonce only to the `<script>` tag of the page layer. A script must then pass two policies: the inherited one and the nonce one."
2. "**The scripts of the page do not run.** The nonce blocks them. A chart or a diagram that draws with a script shows nothing. T3 Code and MCP Apps run the scripts of a page. Whether this app runs them is a product choice of its own, and this spec does not make it."

Checks:

- A browser test in Chromium (in CI, with the one-time WebKit proof below) shows that the layer file with the nonce runs, and that an inline script of an agent page, a script file of the app origin with no nonce, and a read of `parent.document` all fail. ("Done when" item 4.)
- The frame never has `allow-same-origin`.
- Each `srcdoc` gets a new nonce. Two frames never share one.
- `bun preflight` passes, and `bun run test:desktop` passes.

The WebKit proof passed on 2026-12-22 with the WebKit build of Playwright 1.65 (build 2388). WebKit does not run in CI. Run this spec with a WebKit project again when Playwright moves to a new major version.

## Tests

1. Browser test, Chromium in CI, with the one-time WebKit proof above: "a script of an agent page runs in the page frame". Score 95: it guards the one security boundary of the spec, and only a real browser engine can prove a CSP and a sandbox.
2. "two page frames share one nonce"

## Files

New: `web/src/components/notes/page-frame.tsx` (or a change in `web/src/components/agent-html.tsx`), a fixture layer file for the tests, the browser test in `e2e/`. Changed: the CSP of the app, if the frame needs it.

## Dependencies

None in this spec. The tests render a fixture page, so this issue does not wait for the runner attachment paths. Issue 07 builds on it.
