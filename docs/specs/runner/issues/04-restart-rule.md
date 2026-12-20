# The restart rule

Status: built in PR NNN. The rule and the log reader are in `runner/restart/`.

Wave 2. Spec: [the runner](../spec.md), sections 5.5 and 6 (item 4).

## What

1. A pure function in `runner/restart/` with no I/O. Its input for one thread, from spec section 5.5:
   - The turns with no `result`, and whether each one has a `run.cancel` entry.
   - Whether an approval of the turn that ran is open.
   - The count of restart recoveries in a row.
   - The owner setting "resume a cut turn" for the repository of the thread.
   - Whether the `driver` table holds saved data for the thread and the log holds a `run.start`.
2. Its output: `end` for each cancelled turn with no `result`. For the turn that ran: `resume` or `wait`, with the reason of a `wait`. With no turn that ran: `none`.
3. The cases of spec section 5.5:
   - No turn with no `result`: `none`.
   - A cancelled turn with no `result`: `end` for that turn. The runner writes only the `result`. It does not call `ended` of the queue.
   - The turn that ran, and an approval of that turn is open: `wait`. The runner writes the `result`.
   - Each write of a `result` closes each pending approval of that turn with `approval.update` in the state `cancelled`.
   - The turn that ran, and 3 restart recoveries in a row before this one: `wait`.
   - The turn that ran, and the setting is off: `wait`.
   - The turn that ran, with no saved data or no `run.start`: `wait` with the subtype `runner_restart_no_session`.
   - The turn that ran, in any other case: `resume`.
4. A second pure function that reads a log (the entries of `chat/protocol/thread.ts`) and gives the input of item 1. A turn has no `result` when the log has an entry with its turn id and no `result` for it. A `run.cancel` entry of that turn is a cancel. An `approval` event of the turn that ran with no `approval.update` of its id is an open approval. An open approval of another turn does not count.
5. The fields of the `result` of a turn that the rule ends, as constants. The status is `error` and the terminal reason is `runner_restart`. The subtypes are `runner_restart_cancel`, `runner_restart_resume`, `runner_restart_approval`, `runner_restart_limit`, `runner_restart_setting` and `runner_restart_no_session`. `resultEventSchema` of `chat/protocol/schema.ts` needs the other fields too. Give them as constants: `stopReason` null, `totalCostUsd` null, `costIsEstimate` true, `usage` with each count 0, `text` null, `structuredOutput` null and `errors` empty. The status `error` on a `runner_restart_resume` result shows an error on a turn whose work goes on in the next turn.
6. The text of the note to the agent, as a constant: "Your last turn was cut by a restart of the runner. Go on from where you stopped."

## Why

A restart of the runner happens in each answer of spec question 7.1: an update, a crash, a log out. The pick of section 6, item 4 says which threads go on by themselves. As a pure function, each case is a test with no process and no clock.

## Acceptance check

- Each case of spec section 5.5 has a test (spec section 9, item 3).
- `bun preflight` passes.

## Tests

1. "a turn that the owner cancelled starts again after a restart"
2. "a thread that waits for an approval answers it by itself after a restart"
3. "a thread that crashes at each start resumes for ever"
4. "a turn that ended with its result counts as cut"
5. "a crash after the user message and before run.start leaves the thread stuck"
6. "a cancelled turn with no result keeps no result after a restart"
7. "a turn cut with the setting off resumes by itself"
8. "an approval that got its answer counts as open"
9. "an approval left open by a cancelled turn makes a later cut turn wait"
10. "a first turn cut before its session was saved resumes with no session"

## Dependencies

None.
