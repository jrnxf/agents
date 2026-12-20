# The thread host

Wave 3. Spec: [the runner](../spec.md), sections 4 and 5.4. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.3 and 5.5.

## What

1. Two changes of `runner/queue/`:
   - `makeQueue` takes the queued messages, the turn from the restart outcome and the kept receipts. So a queue starts again from the store.
   - At start, the turn of the queue comes from the restart outcome, never from the saved state.
   - A `resume(turn, data, note)` entry point. It runs in the serial lane of the queue, calls `resume` of the driver, and sets the turn that runs. So a `message.send` during a resumed turn goes to the queue.
   - `resume` gives back the first entry of the new turn: a `user.message` with the note as its text and no `command`.
2. A module in `runner/thread/` that holds one thread, with no socket:
   - `thread.create`: write the thread row and `thread.start`, make the driver of the provider, and send the first message.
   - `message.send`, `queue.remove` and `turn.cancel` go to the queue. The entries, the receipt and the queue change go to the store in one write (spec rule 2).
   - `approval.answer`, `option.set`, `thread.update`, `turn.retry` and `thread.delete` as spec section 5.4 says.
   - Each event of the driver sink goes to the store, through the same serial lane as the commands (spec rule 3). A delta goes only to the readers.
   - `ended` of the sink: call `ended` of the queue. Then commit the `result`, the entries of that step and the new queue state in one write.
   - `approval` of the sink: append an `approval` event with an id and the state `pending`.
   - `process` of the sink: keep the process group id in the `driver` table.
   - After each change, the whole state goes to the readers (protocol section 5.3).
3. A runner core that opens the store and makes a thread host for each thread. It runs the restart rule on each one (spec rule 6). Each output is one write, as spec section 5.5 says:
   - Before any resume, end each agent process group in the `driver` table that still runs, and wait until it is gone.
   - `end`: write only the `result`.
   - `resume`: call `resume` of the queue. Then commit the old `result`, the first entry of the new turn, the queue state and the count in one write.
   - `wait`: commit the `approval.update` of an open approval (`cancelled`) and the `result`. The subtype of the `result` gives the reason.
   - It counts the restart recoveries in the `threads` table, and sets the count to 0 when a turn ends with its own `result`.
4. A function that gives the entries after a cursor and then the live frames, for one thread, as the source of a stream. The server that serves it waits on spec question 7.2.

## Why

The store, the queue and the driver each work alone. The thread host is where they meet, and where rule 2 and rule 6 of the spec hold. It has no socket, so it is the same under each answer of spec questions 7.1 and 7.2, and each line calls it.

## Acceptance check

- With the fake driver, send a message, steer, queue two messages and cancel a turn. The store holds the entries in order with no gap (spec section 9, item 1).
- A runner core stopped in the middle of a turn and started again resumes the turn or waits, as the restart rule says.
- A command sent two times gives one effect and the same receipt, also after a restart.
- `bun preflight` passes.

## Tests

1. "a queued message is lost when the runner restarts"
2. "a command retried after a restart runs a second time"
3. "a driver event of a cancelled turn lands after its run.cancel"
4. "a turn starts before the restart rule decides"
5. "a message sent during a resumed turn starts a second turn"
6. "a crash between the result and the queue end leaves the thread stuck"
7. "a resume after a crash runs two agents on one session"

## Dependencies

Issue 02 (the store), issue 03 (the sink type and the fake driver) and issue 04 (the restart rule). PR 436, the fixes of the queue.
