# A call is running or finished, never both, and its timer never resets

Status: built in PR 314.

Wave 1. Spec: [a live run page that does not flicker or jump](../spec.md), 4.4 and rule 4.

## What

1. A call row renders from one state value: writing, running or finished. The final facts (exit code, final duration) replace the live timer in the same element and the same frame. No frame shows "exit 0 · 2.1s" next to a live "0.8s".
2. Find why the result facts arrive while `step.status` is still `running` (`chat/client/run-stream.ts`), and derive the row state so a result means finished.
3. The live timer starts at `callStartedAt`, when the command starts to run. While the model writes the input, the row shows no timer. Remove the `?? step.startedAt` fallback in `PinnedCall` (`web/src/components/chat/agent-message.tsx`).
4. The final duration of the row measures the same span as the live timer (execution only), so the value does not jump at the end. The writing time can show in the call detail as its own figure. `call.ms` (`callTime` in `chat/client/outline.ts`) keeps its use for the fold line and the long-call bar, or the fold line moves to the same span. Pick one meaning per place and write it down in the code.

## Why

One frame showed both a final and a live time (spec 2.1). The live timer counted to 1.1s while the input streamed, then went back to 0.0s. The final time (2.1s) counts the writing time, and the live timer (0.8s) does not. Microsoft: "Don't restart progress." Codex sets the duration and clears the start time in one change, and takes the start time when the command begins.

## Acceptance check

- In the fake service, a call shows no timer while its input streams, a timer from 0.0s when it runs, and a final duration within one tick of the last live value.
- No frame of a recording shows a final and a live time on one row.
- `bun preflight` passes.

## Tests

1. "a call timer goes back to 0.0s when the command starts"
2. "a finished call shows its exit code beside a running timer"

## Dependencies

None.
