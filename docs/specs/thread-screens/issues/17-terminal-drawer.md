# The terminal drawer

Status: part A (the runner side) built in this issue's first pull request. Part B (the drawer) comes next: it builds on the open-in-editor code of PR 753, which merged on 2026-12-24.

Spec: [the screens of a thread](../spec.md), section 5.16. The runner side: [runner spec](../../runner/spec.md), section 5.17. [Decision 0018](../../../decisions/0018-the-terminal-runs-as-the-owner.md). The owner picked the PTY in the runner, a shell as the owner, a shell that keeps running while hidden, and xterm.js.

This is not [desktop shell issue 17](../../desktop-shell/issues/17-open-in-editor.md), the open-in-editor build of PR 753, in another spec folder.

## What

Part A, the runner:

1. `runner/terminal/terminals.ts`: the terminals of each thread, a PTY each, the kept output, the env allow-list, the end at archive, delete and stop.
2. The six paths of `chat/protocol/terminal.ts` on the socket (`runner/server/terminal-paths.ts`).

Part B, the app:

1. `web/src/lib/terminal.ts`: the SSE reader, the input batched for each animation frame, the resize debounce.
2. The drawer, the ⌃` key, View > Terminal, and the gate: a thread of a runner source in the shell only.

## Why

The owner had to leave the app to run a command in the thread's folder. VS Code, Cursor, Zed, T3 Code and Claude Code desktop each have a terminal beside the agent.

## Acceptance check

- Part A: a shell starts in the thread's folder and echoes through the socket. A runner key is absent from its env. Archive, delete and the stop of the runner end it. A second reader gets the kept output. The tool server on TCP answers 404 for a terminal path.
- Part B: ⌃` opens the drawer on a thread of this Mac. `echo hi` shows `hi`. Hide and show keep the screen.

## Tests

Part A, each for a named risk:

1. `runner/terminal/terminals.test.ts`: the start folder (a command runs in the wrong repository), the env (a runner key leaks into the shell), the end (a hidden shell outlives its thread or the runner), the kept output (the screen is lost on reopen, or the memory grows without end), the resize (a full-screen tool draws at the wrong size).
2. `runner/server/server.test.ts`: a shell answers on the socket and on no other server (a path answers for a thread that does not exist, the output never reaches the app, or an agent with a thread token reaches a shell through the tool server).
