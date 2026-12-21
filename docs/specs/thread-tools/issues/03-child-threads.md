# The child thread tools

Status: built in PR 522.

Wave 2. Spec: [tools for threads](../spec.md), sections 5.5, 5.6 and 5.8, rules 4, 5 and 8, and section 6, items 1, 2, 3, 7 and 8.

## What

1. `thread.start`, `thread.send`, `thread.wait` and `thread.stop` in `runner/tools/thread.ts`.
2. `runner/tools/limits.ts`: depth 1, 6 running children, 20 children that are not archived. `thread.start` is not in the `tools/list` of a child. The errors `children_busy` and `children_full` name the threads.
3. The mode rule: a child gets the mode of its parent or a narrower one. The order: `plan`, `dontAsk`, `default`, `acceptEdits`, `auto`, `bypassPermissions`, from the rank of each mode in `DriverModes.ranks`. `thread.start` refuses a mode with no rank as an input. As the target of a send, a mode with no rank (the empty mode too) counts as the widest. The mode of the caller is the narrower of the mode that its turn started in and its setting now.
4. The core takes `parent` and `from` on `thread.create`, and `from` on `message.send`. The app socket refuses each command with a `from` key with 403 `from_refused` before it reaches the core. Only the tool server and the watch may supply it in process. The core refuses a `parent` that is not a thread of the runner with `parent_unknown`.
5. `thread.wait` returns when each thread is not `running` or the time ends. A wait in memory ends with its turn.
6. The notice: when a child ends a turn and no `thread.wait` covers it, the runner sends the parent a `message.send` with `how: auto` and `from`. A command id is a UUID on the wire, so the id is a version 5 UUID of `notice:<child>:<turn>` (`runner/tools/ids.ts`). Each act of a tool gets a UUID of its cause too, from the id of the tool call. At start, the runner sends the notice of the last turn of each child when a crash lost it: no receipt in the parent, and no stored result of a wait of the parent that gave the end of the child.
7. A delete of a parent cancels the turn of each child that runs. The children stay.
8. The limits count from the store at start, not from memory.
9. `thread.send` to a thread with a wider mode than the caller's mode (for example `default` to `bypassPermissions`) asks the owner with an approval card first, in the thread of the caller. With no yes, it sends nothing. The wider of the setting of the target and the mode of its running turn counts. After a yes, the send stops when the calling turn ended or the target mode grew wider.
10. Loops: `wait`, `send` and `stop` refuse the caller as the target, and `wait` refuses the parent of the caller. A turn sends at most 20 messages. At most 20 turns in a row may start from a message of an agent, counted in memory.
11. A retry of a turn whose message came from another thread keeps its `from`.
12. The result of `thread.start` is the id, the title and the state of the child. It has no link yet: `LINK_SCHEME` is only in `desktop/contract.ts` until PR 515 moves it to `chat/protocol`.

## Why

Decision 0013 keeps nested sub-work. Codex, Claude Code and T3 Code each give the agent tools to start, message, wait for and stop a child. A child is a full thread, so the restart rule and the approvals of the runner hold for it with no new code.

## Acceptance check

- A real Haiku turn starts two children, waits for both, and ends with both answers. Record the run for a replay. Done: `tests/fixtures/sdk/child-threads.jsonl`. The query is the parent turn on a real runner core, and each child runs on the fake driver, so the recording costs one query.
- A child turn that asks for an approval makes `thread.wait` return `waiting` for that child.
- `bun preflight` passes.

## Tests

1. "a child can start a grandchild"
2. "a child gets a wider mode than its parent"
3. "a restart while a parent waits loses a child or sends a notice twice"
4. "a wait of 5m is cut by the idle timeout". A wait of 13s stands for 5m. Measured on 2026-12-21 with Bun 1.4.3: `Bun.serve` did not cut this POST with a body even at an idle timeout of 5s. So the test guards a later Bun that does, and it failed first only because `thread.wait` did not exist.
5. Runner test in `runner/server/server.test.ts` for both `thread.create` and `message.send` — "an app can forge a sender by passing `from` through the socket". Assert a refusal and no thread creation or message delivery.
6. "a default-mode agent sends work to a bypass thread with no approval"

## Files

New: `runner/tools/thread.ts`, `runner/tools/limits.ts`, `runner/tools/ids.ts`, `runner/core/children.ts` (the notices, the waits and the chains). Changed: `runner/core/core.ts`, `runner/thread/host.ts`, `runner/queue/queue.ts` (the queue keeps `from`), `runner/mcp/server.ts` (the id of the tool call, and no `start` for a child), `runner/server/server.ts` (the refusal of `from`).

The other build of the Mac app changes `runner/thread/host.ts` now. Rebase on it, and keep the host change small. The host change has four parts: `create` copies `parent`, `title` and `from`. A hook tells the core that a turn ended. The approval path opens to a tool handler. The last message keeps its `from` for a retry.

## Dependencies

Issue 01 (the fields `parent` and `from`). Issue 02 (the tool server).
