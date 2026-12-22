# The effort

Status: built in PR 538.

Wave 2. Spec: [more drivers](../spec.md), section 5.7.

## What

1. `chat/protocol/commands.ts`: an optional `effort` in `thread.create`. `chat/protocol/session.ts`: an `effort` session option with the efforts of the current model, when that list is not empty. `option.set` with the id `effort` is valid.
2. `runner/thread/host.ts`: `ThreadSettings` keeps `effort`. `option.set` of `effort` writes `thread.update` with the new effort and passes it to the driver on the next turn. A change of model to one that has no such effort sets the effort to the default effort of the new model.
3. The Claude driver gets the effort from the thread host (`ClaudeThreadOptions.effort` exists, and the host never sets it today).
4. The composer (`web/src/components/thread/thread-composer.tsx`, `chat/client/composer.ts`) shows the efforts as a second column inside the model menu. The trigger shows both: "Opus 5.5 · high". The new thread screen does the same.

## Implementation notes

- The runner records the initial effort in `thread.start` and the effort after a model change in the same `thread.update` as the model. A model change without an effort clears the old one on replay.
- When the provider gives no default effort, "Default" leaves the choice to the agent. Its value is the empty string, as for the default model. A model with no levels has no effort column.
- The phone shows the columns in the plus sheet. A change of effort also makes a new draft for a retry, so Send cannot reuse a command with the old effort.

## Why

Codex gives each model its own efforts, and Claude takes an effort on each query. T3 Code puts the effort pick inside the model menu, and Codex CLI picks both in one flow (spec section 2.5).

## Acceptance check

- A Claude thread made with effort `high` runs each query with `high`.
- A change of effort in the composer reaches the next turn, and the log holds a `thread.update` with it.
- A change of model drops an effort that the new model does not have.
- `bun preflight` passes.

## Tests

1. "the effort that the owner picked never reaches the agent"
2. "a model change keeps an effort that the new model refuses"

## Dependencies

Issue 01, for the efforts of each model.
