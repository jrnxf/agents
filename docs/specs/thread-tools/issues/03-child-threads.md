# The child thread tools

Status: open.

Wave 2. Spec: [tools for threads](../spec.md), sections 5.5, 5.6 and 5.8, rules 4, 5 and 8, and section 6, items 1, 2, 3, 7 and 8.

## What

1. `thread.start`, `thread.send`, `thread.wait` and `thread.stop` in `runner/tools/thread.ts`.
2. `runner/tools/limits.ts`: depth 1, 6 running children, 20 children that are not archived. `thread.start` is not in the `tools/list` of a child. The errors `children_busy` and `children_full` name the threads.
3. The mode rule: a child gets the mode of its parent or a narrower one. The order: `plan`, `default`, `acceptEdits`, `auto`, `bypassPermissions`.
4. The core takes `parent` and `from` on `thread.create`, and `from` on `message.send`. The app socket must refuse both commands with `from` before they reach the core. Only the tool server and the watch may supply it in process.
5. `thread.wait` returns when each thread is not `running` or the time ends. A wait in memory ends with its turn.
6. The notice: when a child ends a turn and no `thread.wait` covers it, the runner sends the parent a `message.send` with `how: auto`, `from` and the command id `notice:<child>:<turn>`.
7. A delete of a parent cancels the turn of each child that runs. The children stay.
8. The limits count from the store at start, not from memory.
9. `thread.send` to a thread with a wider mode than the caller's mode (for example `default` to `bypassPermissions`) asks the owner with an approval card first, in the thread of the caller. With no yes, it sends nothing.

## Why

Decision 0013 keeps nested sub-work. Codex, Claude Code and T3 Code each give the agent tools to start, message, wait for and stop a child. A child is a full thread, so the restart rule and the approvals of the runner hold for it with no new code.

## Acceptance check

- A real Haiku turn starts two children, waits for both, and ends with both answers. Record the run for a replay.
- A child turn that asks for an approval makes `thread.wait` return `waiting` for that child.
- `bun preflight` passes.

## Tests

1. "a child can start a grandchild"
2. "a child gets a wider mode than its parent"
3. "a restart while a parent waits loses a child or sends a notice twice"
4. "a wait of 5m is cut by the idle timeout"
5. Runner test in `runner/server/server.test.ts` for both `thread.create` and `message.send` — "an app can forge a sender by passing `from` through the socket". Assert a refusal and no thread creation or message delivery.
6. "a default-mode agent sends work to a bypass thread with no approval"

## Files

New: `runner/tools/thread.ts`, `runner/tools/limits.ts`. Changed: `runner/core/core.ts`, `runner/thread/host.ts`, `runner/server/server.ts` (the refusal of `from`).

The other build of the Mac app changes `runner/thread/host.ts` now. Rebase on it, and keep the host change to the notice and the delete.

## Dependencies

Issue 01 (the fields `parent` and `from`). Issue 02 (the tool server).
