# The restart rule

Wave 2. Spec: [the runner](../spec.md), sections 5.5 and 6 (item 4).

## What

1. A pure function in `runner/restart/` with no I/O. Its input for one thread: whether its last turn is cut, and whether the owner cancelled that turn. Also whether an approval waits for an answer, and the count of restart recoveries in a row. Its output: `none`, `end`, `resume` or `wait`, with the reason of a `wait`.
2. The cases of spec section 5.5:
   - No cut turn: `none`.
   - The owner cancelled the turn: `end`. The runner writes the `result` and calls `ended` of the queue, so the next queued message starts.
   - An approval waits for an answer: `wait`. The runner closes the approval with `approval.update` in the state `cancelled`, then writes the `result`.
   - 3 restart recoveries in a row before this one: `wait`.
   - Any other cut turn: `resume`.
3. A second pure function that reads a log (the entries of `chat/protocol/thread.ts`) and gives the input of item 1. A turn is cut when the log has an entry with its turn id and no `result` for it. A `run.cancel` entry of that turn is a cancel. An `approval.request` with no `approval.update` is an open approval.
4. The terminal reason of the `result` of a cut turn, as a constant: `runner_restart`.
5. The text of the note to the agent, as a constant: "Your last turn was cut by a restart of the runner. Go on from where you stopped."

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
6. "a cancelled cut turn keeps the queued messages from starting"

## Dependencies

None.
