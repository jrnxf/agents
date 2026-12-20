# The thread view

Wave 1. Spec: [the screens of a thread](../spec.md), sections 5.1, 5.2, 5.3 and 5.14.

## What

1. A fake thread source in `web/src/` for tests and for the dev server. It serves the protocol paths from a log in memory. A test adds entries to the log and sets the `session` frame. The desktop shell reuses it: its sidebar issues 05 to 08 depend on this issue and issue 05, which add the thread paths and the list paths. Its issue 04 keeps only fixture summaries for its own unit tests. Each path, with the issue that adds it:
   - `GET /v1/info`, `GET /v1/threads/:thread/events`, `GET /v1/threads/:thread/history`, and `POST /v1/threads/:thread/commands` with its receipts: this issue. Issues 03, 05 and 07 send their commands through it.
   - `POST /v1/attachments` and the fixed list of the Claude provider: issue 02.
   - `GET /v1/threads` and `GET /v1/threads/events`: issue 05, for the child threads. Issue 09 reads them too.
   - `thread.create` through the command path: issue 06.
   - The `mailbox` of the state and `DELETE /v1/threads/:thread/mailbox/:command`: issue 07.
2. A view model in `chat/client/` that turns the entries of a thread into turns. Name its type `ThreadTurn`: it is not the `Turn` of `chat/client/turns.ts`, which is one model turn. Each turn holds the message of the owner, its steps, its work time, its count of steps, its live step, and its answer split into the lead and the body. It has no React and no DOM. Build on `chat/client/turns.ts`. Do not add a second grouping. Group by the `turn` field of each entry, not by position: a cut turn writes its `approval.update` and its `result` after the `user.message` of the next turn (spec section 2.1). An entry with no `turn` is between two turns. A resumed turn starts with two `run.start` entries with the same `turn` id (section 5.9), so the view model keeps them in one turn.
3. Move `workedMs` and `shownWorkMs` from `web/src/components/chat/work-time.ts` into `chat/client/`, with their tests. The chat wall lets `chat/` import only `chat/` and npm packages (`scripts/lint/agents-plugin.ts`), so the view model cannot import them from `web/`. `agent-message.tsx` imports them from the new place.
4. The thread view in `web/src/`: the top bar (repository mark, title, agent pill, place pill, state pill, panel toggle), the conversation, and the system lines of section 5.3. The agent pill does not show until the gap of the agent closes (section 5.14). The place pill says "This Mac" when the `runner` of `thread.start` is the `id` of `GET /v1/info`. The system lines include the limit line ("You hit the 5h limit. It resets at 18:00.", from the last `rate_limit.sample` with the status `rejected` before the `result`) and the refusal line of a `model.refusal`. The refusal line is host only: only the model proxy of the host writes `model.refusal`, and a runner thread never has one (section 5.14). Build it on the fake source, so it shows when the host runner moves to the protocol. "You stopped this turn." shows after a `run.cancel` only when the entry right after it is not a `user.message` with no `queuedId`: on a runner thread, that pair is "Send now" (section 5.3). The composer, the cards and the panel are slots that later issues fill.
5. The fold: "Worked 3m 40s · 9 steps", with no "for". Change `WorkHeader` in `web/src/components/chat/agent-message.tsx`, so the run page and the thread view say the same thing. Two browser tests read the old text, so update them in the same change: `e2e/controls.spec.ts` (it asserts `/^Worked for .* 4 steps$/`) and `e2e/end-of-run.spec.ts` (it parses "Worked for"). A click opens the steps in place.
6. The live step of a running turn: a spinner, the verb and the argument, and the time of the step.
7. The scroll: the thread opens at its end, stays at the end while the owner is there, and stays put when the owner scrolled up.
8. A skeleton in the shape of the turns while the history loads. No "Loading..." text.

## Why

Each other screen of a thread sits in this view. The fake source lets each later issue build and test before the runner serves the app (runner question 7.2).

## Acceptance check

- A thread of the fake source with three finished turns and one running turn shows three folds and one live step.
- A command sent to the fake source gets its receipt, and the fake source writes its entries to the log.
- The fold time leaves out the waits for the owner.
- The lead of each answer is in the strong style, and the body in the normal style.
- A turn that a `rate_limit.sample` with the status `rejected` stopped shows the limit line with the window and the reset time.
- The run page shows "Worked 11s · 5 steps", with no "for". The two browser tests that read the old text pass with the new one.
- `chat/client/` has no import from `web/`.
- `bun preflight` passes.

## Tests

1. "the fold counts the time the turn waited for the owner" (a unit test of the view model)
2. "a running turn shows a fold before it ends" (a unit test of the view model)
3. "the answer lead is the first paragraph of a step, not of the answer" (a unit test of the view model)
4. "a resumed turn splits into two turns" (a unit test of the view model: two `run.start` entries with one `turn` id give one turn)
5. "send now puts the next message in the old turn" (a unit test of the view model: a `run.cancel` and a `user.message` with a new `turn` id, then the `result` of the old `turn` id, give two turns, each with its own entries)

## Dependencies

None.
