# Pause new runs

Status: built in PR 656. The toggle, the banner and the Machines card stay with the desktop shell (its section 5.13).

Wave 7. Spec: [the runner](../spec.md), rule 11, sections 5.14 and 5.16, and the reversible picks of the second round (item 11). Desktop shell: [the desktop shell](../../desktop-shell/spec.md), sections 5.13 and 5.24.

## What

1. The protocol addition of spec section 5.15: the settings answer gets optional `paused`, a boolean (`runnerSettingsSchema` in `chat/protocol/settings.ts`). `PATCH /v1/settings` takes it.
2. The `settings` table of the tools spec gets `paused` (0 or 1, default 0), with a new schema version in `runner/store/migrate.ts`. So a pause survives a restart.
3. The held starts. While paused, the thread host starts no new turn. Each command that would start one is accepted, and its message waits in the queue:
   - `message.send` to an idle thread.
   - `thread.create`. Its first message waits.
   - `turn.retry`.
   - A message from another thread (`thread.send`).
   - A fix of auto-fix (tools issue 07).
4. What runs while paused (spec rule 11):
   - A turn that runs ends as usual.
   - A steer, an approval answer, a question answer and a cancel work as before. A cancel of a running turn does not start the next queued message.
   - A resume of the restart rule: it is the turn that ran before the stop.
   - A task turn (issue 16): it belongs to a session that was already live.
   - An upload (issue 09).
5. "Take new runs". When `paused` goes to false, each thread with a queue starts its first message, the oldest queued message first, across threads.
6. The gate is one function of the runner core, read by each thread host before it starts a turn. The queue (`runner/queue/queue.ts`) gets a way to hold its next start, and to start it later.
7. The state of the thread shows the hold. A thread with a queued message and no turn while paused gives that in its state, so the banner of a thread can say why nothing runs. The Machines card and the banner read `paused` from the settings path.

## Why

The Machines screen of the desktop shell has the toggle "Pause new runs" for This Mac (desktop shell section 5.13). The owner can stop new work on the Mac, for example before a restart or on a slow network, and lose no turn and no queued message. No product checked has such a pause, so the spec takes the plainest meaning of the label (spec section 5.14).

## Acceptance check

- With `paused` on, a `message.send` to an idle thread queues it, and a running turn ends with its own `result`. "Take new runs" starts it (spec section 9, item 13).
- With `paused` on, a cancel of a running turn ends the turn, and the next queued message stays queued.
- A pause survives a restart of the runner. A cut turn still resumes by the restart rule.
- "Take new runs" starts the oldest queued message first, across threads, also after a restart.
- A start with the pause off starts the queue of each idle thread.
- "Take new runs" and a start with the pause off start nothing in a thread whose cut turn waits for the owner, also after more restarts. A new message in its queue ends the wait.
- `bun preflight` passes.

## The picks of the build

1. **The reason of a held thread is text for the owner.** The state of a thread with a queued message, no turn and the pause on gets `reason: "New runs are paused on this Mac."` (`PAUSED_REASON` in `runner/thread/host.ts`). `reason` is already text for the owner when a thread cannot run (the composer shows it when send is off), so a code would break that use.
2. **A queued message keeps its time.** The saved JSON of each queued message gets `at`, the time it joined the queue, as Jenkins keeps `inQueueSince` for each queued item. So "Take new runs" after a restart still starts the oldest message first. The column already holds JSON text, so no store step is needed. A message that an older runner saved has no `at`, and it counts from the load of its queue. The order of the messages of one thread does not change. Each queued message also gets `logSeq`, the last `seq` of the thread's log when it joined, for the wait for the owner below.
3. **A task turn runs while paused.** The queue `begin` of issue 16 does not read the pause. When a task turn ends, the next queued message stays held. If issue 16 lands after this issue, the same rule holds with no change, because the gate is in the start of the next queued message.
4. **Each start goes through one gate.** `turn.retry`, `thread.send` (the notice of a child) and a fix of auto-fix each send a `message.send` to the queue, so the gate of the queue holds all of them. The first message of a `thread.create` waits in the queue too.
5. **A start with the pause off runs "Take new runs" once, and both skip a thread that waits for the owner.** A stop during "Take new runs" leaves the rest of the queue in idle threads, and the restart rule starts no queued message. So after the start, each idle thread starts its first message, the oldest first. A thread waits for the owner when the last `result` of its log is a wait of the restart rule (an approval, no session, the limit or the setting), no turn started after it, and each queued message joined the queue before it: its `logSeq` is lower than the `seq` of that `result`. The host compares log seqs, not times, so a clock step back does not turn a new message into an old one or an old one into a new one. A message that an older runner saved has no `logSeq`, and it counts as older than the wait. The host reads this from its log each time, inside its own serial lane (`waitsForOwner` in `runner/thread/host.ts`). So the wait holds over more restarts, also after the cut turn has its `result`, and also for a "Take new runs" that comes before the restart rule writes the wait. The wait ends when a turn starts (the owner sends with the pause off or retries), when the owner removes the queue, or when a new message joins the queue. A new message ends it because without the pause it would start the queue at once.
6. **The store step is plain SQL, as each column step of main is.** It is version 12, because main took 10 and 11 while the branch was open. A step runs by its place in the list. A dev store from an earlier build of this branch that has `paused` at version 10 or 11 fails at open with "duplicate column name: paused": delete it. A store that an earlier build left at version 12 is correct.

## Tests

1. "a pause holds a new message, the running turn ends, and Take new runs starts it" (assert: a pause cuts the turn that runs, or a held message starts at once)
2. "a cancel or a Send now while paused ends the turn and starts nothing" (assert: a cancel or a Send now while paused starts a queued message)
3. "a pause holds after a restart, and a cut turn still resumes" (assert: a pause is lost at a restart, or it blocks the restart rule)
4. "Take new runs starts the oldest waiting message first, across threads and after a restart" (assert: the threads start in the order they loaded, or a restart forgets when each message joined the queue). The store lists the threads by id, so the test gives fixed ids: the thread with the newer message loads first.
5. "Take new runs while a turn runs starts the next message only after it ends" (assert: two turns of one thread start at once)
6. "a start with new runs not paused starts the queue of an idle thread, and not of a thread whose cut turn waits" (assert: a stop during "Take new runs" strands the rest of the queue, or a start skips the owner's wait, also at a second restart)
7. "Take new runs starts nothing in a thread whose cut turn waits, until a new message joins its queue" (assert: "Take new runs" after a restart skips the owner's wait, or a message sent while paused stays behind it)
8. "Take new runs before the start ends starts nothing in a thread whose cut turn waits" (assert: a "Take new runs" during the start reads the wait before the restart rule writes it)

All eight are in `runner/core/core.test.ts`, with the fake driver and a throwaway store.

## Files

Changed: `chat/protocol/settings.ts`, `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/server/server.ts` (the settings path), `runner/core/core.ts`, `runner/thread/host.ts`, `runner/queue/queue.ts`, `runner/queue/types.ts`.

## Dependencies

Inside this spec: none. Issue 09 and issue 16 each add something that runs while paused. Whichever issue lands second keeps that rule.

Across specs: tools issue 07 (the settings path `GET` and `PATCH /v1/settings`, the `settings` table, and auto-fix). The toggle, its banner and the Machines card belong to the desktop shell spec (its section 5.13).

## What it does not do

- A pause of one thread or one repository.
- A pause of the host runner, or of another Mac through the hub: the hub copy spec.
