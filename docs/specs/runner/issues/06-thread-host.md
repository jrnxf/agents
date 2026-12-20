# The thread host

Wave 3. Spec: [the runner](../spec.md), sections 4 and 5.4. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.3 and 5.5.

## What

1. A change of `runner/queue/`: `makeQueue` takes a saved state (the queued messages, the turn that runs or none) and the kept receipts, so a queue starts again from the store.
2. A module in `runner/thread/` that holds one thread, with no socket:
   - `thread.create`: write the thread row and `thread.start`, make the driver of the provider, and send the first message.
   - `message.send`, `queue.remove` and `turn.cancel` go to the queue. The entries, the receipt and the queue change go to the store in one write (spec rule 2).
   - `approval.answer`, `option.set`, `thread.update`, `turn.retry` and `thread.delete` as spec section 5.4 says.
   - Each event of the driver sink goes to the store. A delta goes only to the readers.
   - After each change, the whole state goes to the readers (protocol section 5.3).
3. A runner core that opens the store, makes a thread host for each thread, runs the restart rule on each one (spec rule 6), and calls `resume` of the driver or writes the note of a `wait`. It counts the crash recoveries in the `threads` table, and sets the count to 0 when a turn ends with its own `result`.
4. A function that gives the entries after a cursor and then the live frames, for one thread, as the source of a stream. The server that serves it waits on spec question 7.2.

## Why

The store, the queue and the driver each work alone. The thread host is where they meet, and where rule 2 and rule 6 of the spec hold. It has no socket, so it is the same under each answer of spec questions 7.1 and 7.2, and each line calls it.

## Acceptance check

- With the fake driver: a send, a steer, two queued messages and a cancel give the entries in order with no gap in the store (spec section 9, item 1).
- A runner core stopped in the middle of a turn and started again resumes the turn or waits, as the restart rule says.
- A command sent two times gives one effect and the same receipt, also after a restart.
- `bun preflight` passes.

## Tests

1. "a queued message is lost when the runner restarts"
2. "a command retried after a restart runs a second time"
3. "a driver event of a cancelled turn lands after its run.cancel"
4. "a turn starts before the restart rule decides"

## Dependencies

Issue 02 (the store), issue 03 (the sink type and the fake driver) and issue 04 (the restart rule). The pull request with the fixes of the queue.
