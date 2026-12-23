# The cause of a cancel and a new thread with no mode

Status: built in the pull request of the branch `feat/protocol-cancel-cause`.

Wave 6. Spec: [thread protocol](../spec.md), sections 5.19 and 5.20. Both parts are reversible: each is an optional field (rule 7).

## What

1. The cause of a cancel:
   - `run.cancel` gets an optional `cause`: `stop` or `send_now`, in `chat/protocol/events.ts` and `chat/protocol/schema.ts`. `causeOf(event)` reads it. A value that it does not know reads as `unknown`. No `cause` reads as none: a runner of today wrote the event.
   - `cut()` in `runner/queue/queue.ts` takes the cause and writes it on the `run.cancel`. A `turn.cancel` gives `stop`. A `message.send` with `how: "interrupt"` gives `send_now`. A stop by a tool of another thread gives `stop`.
   - `stoppedLine` in `chat/client/thread-turns.ts` reads `cause`. With `stop`, the turn ends with "You stopped this turn.". With `send_now`, it shows no line, because the next turn shows. With no `cause` or `unknown`, it keeps the rule of today: the next entry decides.
2. A `thread.create` with no mode:
   - `permissionMode` of `thread.create` becomes optional in `chat/protocol/commands.ts`.
   - With none, `create()` of the thread host (`runner/thread/host.ts`) takes the default mode of the provider (`providerModes` of `runner/providers/index.ts`). The host does it, not the core (`runner/core/core.ts`): the default of a provider that `providerModes` does not name comes from its driver, and the host makes the driver.
   - `thread.start` holds the mode that the runner took, in each case.
3. Fixtures in `tests/fixtures/protocol/`: a `run.cancel` with each `cause` and with an unknown one, and a `thread.create` with no mode.

## Why

Today the screens guess the cause of a cancel from the next entry. A "Send now" whose message the runner refuses shows as a stop. T3 Code keeps a reason on each stop.

Today a `thread.create` must name a mode, so the phone must know the modes of each provider. `GET /v1/providers` gives them, but a command from the phone can wait in the mailbox, and the default of the Mac can change. Codex and OpenCode take a new thread with no mode.

## Acceptance check

- A runner test stops a turn with `turn.cancel`. Its `run.cancel` holds `cause: "stop"`, and the thread view shows "You stopped this turn.".
- A runner test sends a message with `how: "interrupt"`. Its `run.cancel` holds `cause: "send_now"`, and the thread view shows no stop line.
- A log of today with no `cause` shows the same lines as before.
- A `thread.create` with no mode starts a thread in the `defaultMode` of its provider. `thread.start` holds that mode.
- `bun preflight` passes.

## Tests

1. "the cause of a cancel decides the stop line"
2. "a thread with no mode takes the default mode of its provider"

## Files

Changed: `chat/protocol/events.ts`, `chat/protocol/schema.ts`, `chat/protocol/commands.ts`, `runner/queue/queue.ts`, `runner/queue/queue.test.ts`, `runner/thread/host.ts`, `runner/core/core.test.ts`, `chat/client/thread-turns.ts`, `chat/client/thread-turns.test.ts`, `web/src/api/fake-source/thread.ts`, and the fixtures in `tests/fixtures/protocol/`.

## Dependencies

Inside this spec: none. Issue 10 copies `cause` into `lastResult` of the summary.

Across specs:

- The end of the "tools for threads" build. Its open issues edit `chat/protocol/` and `runner/core/core.ts`, and a stop by a tool goes through `runner/tools/thread.ts`. This issue starts when that build ends.
- The thread screens spec, section 5.3: the stop line. Its gap row of the cause of a `run.cancel` closes when this issue lands.

## What it does not do

- Who stopped a turn from another thread. The tools for threads spec can add it.
- A mode list of each driver. `GET /v1/providers` gives the modes already.
- The phone with a runner of today. That runner refuses a `thread.create` with no mode (`command_invalid`), and the refusal shows in the mailbox (spec section 5.6).
