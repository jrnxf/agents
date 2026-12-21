# Pause new runs

Status: not built.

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
4. What goes on while paused (spec rule 11):
   - A turn that runs goes on to its end.
   - A steer, an approval answer, a question answer and a cancel work as before. A cancel of a running turn does not start the next queued message.
   - A resume of the restart rule: it is the turn that ran before the stop.
   - A task turn (issue 15): it belongs to a session that was already live.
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
- "Take new runs" starts the oldest queued message first, across threads.
- `bun preflight` passes.

## Tests

1. "a pause cuts the turn that runs"
2. "a pause is lost at a restart of the runner"
3. "a cancel while paused starts the next queued message"

## Files

Changed: `chat/protocol/settings.ts`, `runner/store/schema.ts`, `runner/store/migrate.ts`, `runner/server/server.ts` (the settings path), `runner/core/core.ts`, `runner/thread/host.ts`, `runner/queue/queue.ts`, `runner/queue/types.ts`.

## Dependencies

Inside this spec: none. Issue 09 and issue 15 each add something that goes on while paused. Whichever issue lands second keeps that rule.

Across specs: tools issue 07 (the settings path `GET` and `PATCH /v1/settings`, the `settings` table, and auto-fix). The toggle, its banner and the Machines card belong to the desktop shell spec (its section 5.13).

## What it does not do

- A pause of one thread or one repository.
- A pause of the host runner, or of another Mac through the hub: the hub copy spec.
