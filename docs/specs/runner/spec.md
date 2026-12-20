# Spec: the runner on the Mac

Status: not written. The owner's question round for it is open (the permission mode of a new thread, the life of the runner, sleep during a turn, a turn cut by a restart). This folder holds the tasks of the runner build that the owner set before the spec, and the picks that the spec must keep.

## The owner's picks

### The runner is plain TypeScript

In the review of the list of specs on 2026-12-19, the owner picked "a trial first" for Effect: the first task of the runner build writes the queue of a thread two times, plain and with Effect, against the same tests. On 2026-12-20 the owner picked plain TypeScript from the result (decision [0015](../../decisions/0015-the-runner-is-plain-typescript.md)). The wire stays plain (decision 0011).

### A cancel and the queue

An accepted `turn.cancel` stops the turn that it names, and only that turn. The next queued message then starts the next turn, as at the normal end of a turn. A message that the owner does not want any more leaves the queue with `queue.remove`.

The owner's rule for a choice of product behavior is to do what most comparable products do. The behavior of the run page of today is not a reason, because the run page is replaced. Three products were read on 2026-12-20:

| Product | After a cancel, a queued message | Source |
|---|---|---|
| Claude Code (CLI) | Starts the next turn | Its public changelog: "Fixed a queued message being sent without the interrupted tool's result when pressing Esc while a tool was running", and "Fixed Remote Control stop/interrupt from claude.ai not fully canceling the CLI session the same way local Esc does, causing queued messages to never advance after interrupting a stuck tool or prompt" |
| Gemini CLI | Starts the next turn | Its public repository, `main` on 2026-12-20: Esc calls `cancelOngoingRequest(false)`, which keeps the queue (`AppContainer.tsx`, "user is in control"), and `useMessageQueue.ts` sends the queue when the stream is idle |
| Codex CLI | Goes back to the input box as an editable draft | Its public repository, `main` on 2026-12-20, `codex-rs/tui/src/chatwidget/input_restore.rs`: "restore them into the composer separated by newlines rather than auto-submitting the next one" |

Two of the three start the next queued message, so the runner does that. Codex is the exception. Two notes from the same changelog: in Claude Code a person can pull a queued message back into the box before the turn ends ("Use Up arrow to pull queued messages back for editing"), and its cloud sessions cancel a queued message on Stop ("Fixed pressing Stop while a self-hosted runner was still starting not cancelling the queued message"). A cancel in Cursor was not documented in a source that could be read.

The run page of today does the other thing: its `stop()` takes the queue back and ends the run (`docs/specs/interactive-session.md`). It moves to this rule when the host runner moves to the thread protocol (decision 0014, decision 4).

## Issues

| Issue | What it builds |
|---|---|
| [01](issues/01-queue-trial.md) | The queue of a thread, two times, against one set of tests, and the numbers that compare them. Landed with the plain version only |
