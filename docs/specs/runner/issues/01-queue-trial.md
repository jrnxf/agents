# The queue trial: plain and Effect

Status: done in PR 429. The owner picked plain TypeScript, so the Effect version was removed before the merge. The queue is in `runner/queue/`.

Wave 1 of the runner. Spec: [the runner](../spec.md). Protocol: [thread protocol](../../thread-protocol/spec.md), sections 4 and 5.5.

## What

1. The queue of one thread, as a module with no I/O and no socket. It takes commands of [the protocol](../../thread-protocol/issues/02-commands-and-receipts.md), one at a time, in the order in which they came (spec rule 2). It gives back a receipt for each one, and the entries and the state that the command makes.
2. Its behavior:
   - `message.send` while no turn runs starts a turn. While a turn runs, `auto` puts it in the queue, and `steer` sends it into the turn. `interrupt` cuts the turn and starts a new one with it.
   - At the end of a turn, the next queued message starts the next turn.
   - `queue.remove` takes a queued message out. `turn.cancel` ends the turn that it names, and the next queued message starts (spec, "A cancel and the queue").
   - The same command id again gives the first receipt and no second effect.
   - A turn talks to a driver through one small interface. The tests use a fake driver.
3. Write it two times, in two folders: plain TypeScript, and Effect 4. Both pass the same test file, which imports the module through one interface.
4. A short report in the pull request with three numbers for each version: the tests that wait on real time, the lines of code, and the findings of an independent review. Add a recommendation, with its reason from those numbers.

## Why

The owner picked "a trial first" for Effect. The trial is the one option that gives data.

## Acceptance check

- The same test file passes against both versions.
- The tests use no real time: each wait is on a state or a test clock.
- `bun preflight` passes.

## Tests

1. "a message sent while a turn runs is lost when the turn ends"
2. "two messages queued during a turn start in the wrong order"
3. "a cancel of a turn that ended cancels the next one"
4. "a retried send starts a second turn"

## Dependencies

[Thread protocol issue 02](../../thread-protocol/issues/02-commands-and-receipts.md) (the commands and the receipt).

## Note

The result decides for the runner, and the choice is costly to undo once the runner grows. So its pull request stays open for the owner, with the report, until the owner picks.
