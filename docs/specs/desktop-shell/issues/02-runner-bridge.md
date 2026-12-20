# The bridge to the runner

Wave 2. Spec: [the desktop shell](../spec.md), section 5.3. Runner: [section 5.7](../../runner/spec.md).

## What

1. The main process registers `app-runner` as privileged: `standard`, `secure`, `supportFetchAPI`, `stream`.
2. `protocol.handle('app-runner', …)` checks `request.initiatorOrigin`. A request whose origin is not `app://` of the app gets 403 with no call to the socket.
3. An allowed request goes to the socket of the runner with `http.request({ socketPath })`: the method, the path, the headers and the body. The answer streams back with no buffer.
4. The path of the socket is one constant of the shell, next to the data folder of the runner. A test passes another path.
5. The web UI reads the runner at `app-runner://runner`, through the same client code as the hub. Its stream reader is the fetch reader of `chat/client/session-stream.ts`.
6. A fake runner for tests: a small HTTP server on a temporary Unix socket of mode `0600`. It serves `GET /v1/info`, `GET /v1/threads`, `GET /v1/threads/events` (SSE that writes one frame each 100ms) and `POST /v1/threads/:thread/commands`.
7. If the pinned Electron does not give `initiatorOrigin`, build the fallback of section 5.3 (an IPC bridge with a `MessagePort` for each stream) and say so in the pull request.

## Why

The runner listens only on a socket that the window cannot open. The origin check is the security boundary: agent HTML in a sandboxed frame must not send a command to the runner, because a command can run code on the Mac.

## Acceptance check

- With the fake runner, the window reads `/v1/info` and the thread list through `app-runner://runner`.
- A sandboxed `iframe` (`sandbox="allow-scripts"`) in the window calls `fetch('app-runner://runner/v1/info')` and gets 403. The fake runner logs no request.
- The SSE frames of the fake runner reach the window each 100ms, not in one batch at the end. The test reads the time of each frame.
- A `POST` of a command reaches the fake runner with its body whole.
- `bun preflight` passes.

## Tests

1. "a sandboxed frame sends a command to the runner"
2. "the stream reaches the window in one batch"
3. "a command body is cut or lost on the way"

## Dependencies

Issue 01.
