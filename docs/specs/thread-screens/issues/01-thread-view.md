# The thread view

Wave 1. Spec: [the screens of a thread](../spec.md), sections 5.1, 5.2, 5.3 and 5.14.

## What

1. A fake thread source in `web/src/` for tests and for the dev server. It serves the protocol paths from a log in memory. A test adds entries to the log and sets the `session` frame. The desktop shell reuses it for its rows. Each path, with the issue that adds it:
   - `GET /v1/info`, `GET /v1/threads/:thread/events` and `GET /v1/threads/:thread/history`: this issue.
   - `POST /v1/threads/:thread/commands` with its receipts, and `POST /v1/attachments`: issue 02.
   - `GET /v1/threads` and `GET /v1/threads/events`: issue 05, for the child threads. Issue 09 reads them too.
   - `thread.create` through the command path, and the fixed list of the Claude provider: issue 06.
   - The `mailbox` of the state and `DELETE /v1/threads/:thread/mailbox/:command`: issue 07.
2. A view model in `chat/client/` that turns the entries of a thread into turns. Each turn holds the message of the owner, its steps, its work time, its count of steps, its live step, and its answer split into the lead and the body. It has no React and no DOM. Build on `chat/client/turns.ts`. Do not add a second grouping.
3. Move `workedMs` and `shownWorkMs` from `web/src/components/chat/work-time.ts` into `chat/client/`, with their tests. The chat wall lets `chat/` import only `chat/` and npm packages (`scripts/lint/agents-plugin.ts`), so the view model cannot import them from `web/`. The run page and `phone-approval.tsx` import them from the new place.
4. The thread view in `web/src/`: the top bar (repository mark, title, agent pill, place pill, state pill, panel toggle), the conversation, and the system lines of section 5.3. The composer, the cards and the panel are slots that later issues fill.
5. The fold: "Worked 3m 40s · 9 steps", with no "for". Change `WorkHeader` in `web/src/components/chat/agent-message.tsx`, so the run page and the thread view say the same thing. Two browser tests read the old text, so update them in the same change: `e2e/controls.spec.ts` (it asserts `/^Worked for .* 4 steps$/`) and `e2e/end-of-run.spec.ts` (it parses "Worked for"). A click opens the steps in place.
6. The live step of a running turn: a spinner, the verb and the argument, and the time of the step.
7. The scroll: the thread opens at its end, stays at the end while the owner is there, and stays put when the owner scrolled up.
8. A skeleton in the shape of the turns while the history loads. No "Loading..." text.

## Why

Each other screen of a thread sits in this view. The fake source lets each later issue build and test before the runner serves the app (runner question 7.2).

## Acceptance check

- A thread of the fake source with three finished turns and one running turn shows three folds and one live step.
- The fold time leaves out the waits for the owner.
- The lead of each answer is in the strong style, and the body in the normal style.
- The run page shows "Worked 11s · 5 steps", with no "for". The two browser tests that read the old text pass with the new one.
- `chat/client/` has no import from `web/`.
- `bun preflight` passes.

## Tests

1. "the fold counts the time the turn waited for the owner" (a unit test of the view model)
2. "a running turn shows a fold before it ends" (a unit test of the view model)
3. "the answer lead is the first paragraph of a step, not of the answer" (a unit test of the view model)

## Dependencies

None.
