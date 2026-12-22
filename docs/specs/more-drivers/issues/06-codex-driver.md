# The Codex driver

Wave 3. Spec: [more drivers](../spec.md), sections 5.2, 5.4, 5.6 and 6.

Status: built in PR 559.

## What

1. `runner/drivers/codex/driver.ts`: the `Driver` of `runner/queue/types.ts` over the client of issue 05. One process for each thread, kept across turns, ended 2m after the last turn ended (spec section 5.2). `start`, `resume`, `steer` (`turn/steer` with the running turn id), `stop` (`turn/interrupt`, then the process group after 5s) and `modes`.
2. The map of Codex to events of spec section 5.4, in `runner/drivers/codex/map.ts`. `turn/plan/updated` writes the `plan` event of issue 02. `item/commandExecution/outputDelta` goes out as `command.delta`. The kinds that the spec skips write the log line of rule 4.
3. The sign-in and version checks of spec section 5.2, with their lines.
4. `driverContract` in `runner/drivers/contract.ts` gets the option `processPerTurn` (true by default). With false, the stop cases check that no turn runs after `stop`, and one case checks that the process ends after its idle time, with a fake clock. The steer case runs only for a driver that can steer.
5. The Codex driver passes the contract with `processPerTurn: false`, on the fake app-server of issue 05.
6. `makeDriver` in `runner/main.ts` makes a Codex driver for a Codex thread.
7. Approvals and questions are answered with a decline in this issue, with a log line. Issue 07 does them.

## Why

Codex is a full driver (decision 0013). A process kept for each thread is what T3 Code does, and it spares a cold start and a `thread/resume` on each turn (spec section 6, item 8).

## Acceptance check

- The contract passes for the Claude, the fake and the Codex drivers. For the Codex driver, the approval and question cases are skipped until issue 07 turns them on, because this issue declines both.
- One real Codex turn on this Mac answers a message and ends with one `result`. Record the run with the replay tool (`docs/replay.md`) for the pull request.
- A second turn of the same thread uses the same process and keeps the context.
- After 2m with no turn, the process is gone and the thread host has cleared its process group.
- A runner restart in the middle of a Codex turn resumes the thread with `thread/resume`.
- `bun preflight` passes.

## Changes to the plan

- Item 2: the output of a command goes out as `tool.output`, not `command.delta`. In the protocol, `command.delta` is the text of the command as the model writes it, so a client would show the output as the command line. `tool.output` is the live output of a tool, and both clients read it.
- The effort goes on `turn/start`. Codex CLI 0.167.1 takes no effort on `thread/start`. A turn sends the model, the effort and the mode only when they differ from what the Codex thread holds.
- A Bash step shows the command inside the login shell (`cat notes.txt`, not `/bin/zsh -lc 'cat notes.txt'`), as Codex shows it.
- Item 4: `driverContract` also gets `canSteer` and `approvals`. The Codex driver turns approvals off until issue 07.
- After `thread/resume`, Codex sends the token usage of the last turn, with the id of that turn. The driver takes the id of its turn only from the answer of `turn/start` or a `turn/started` after it. The real restart check found this: the resumed turn ran in Codex, and the runner showed nothing.
- The models of a new driver come from the last ready probe of the provider list, and the probe starts with the runner. The thread host checks the effort of a create against them at once, so a Codex create first waits for the probe that runs, or starts a new one after a failed probe, for at most the 5s probe timeout.
- The stop cases of the contract check that the fake app-server has no open Codex turn when `stop` resolves. A `stop` that resolves at once fails them.
- The PR 541 reviews: the client ends the process group when the leader exits, a stored Codex thread has its own restart test with `turn.retry`, and a Claude agent cannot send work to a Codex thread of a higher mode rank with no approval.
- Not here: the context window (no protocol field yet), `account/rateLimits/updated` (issue 08), and the MCP config of Codex (issue 12).

## Tests

1. "a steer during a Codex command starts a second turn"
2. "a stop leaves a Codex turn that writes after its result"
3. "an idle Codex process stays after the thread is done"
4. "a Codex plan does not show above the composer"
5. "a resumed Codex thread drops its new turn after the usage of its last turn"
6. "a create with an effort at the start of the runner is refused"
7. The table test of the shell unwrap in `map.test.ts`

## Dependencies

Issues 02, 04 and 05. Issue 04 gives the `effort` that the first `turn/start` passes.
