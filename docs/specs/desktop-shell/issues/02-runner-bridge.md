# The bridge to the runner

Wave 2. Spec: [the desktop shell](../spec.md), section 5.3. Runner: [section 5.7](../../runner/spec.md).

## What

1. The handler of the `app` scheme of issue 01 sends each path under `/runner/` to the runner. The scheme keeps its privileges of issue 01, with no `corsEnabled`: the page and the runner paths share one origin.
2. For `/runner/`, the handler checks `request.initiatorOrigin` first. It answers 403, with no call to the socket, when the initiator is not exactly `app://app`. That covers `null` (a sandboxed frame) and an absent initiator (a request that the browser started itself).
3. An allowed request loses the `/runner` prefix and goes to the socket of the runner with `http.request({ socketPath })`: the method, the path, the headers and the body. The answer streams back with no buffer.
4. The path of the socket is one constant of the shell, next to the data folder of the runner. A test passes another path.
5. The web UI reads the runner at the base URL `app://app/runner`, through the same client code as the hub. Its stream reader is the fetch reader of `chat/client/session-stream.ts`.
6. Agent HTML renders only in a sandboxed `iframe` without `allow-same-origin`. A small component in `web/` does this, and each screen that shows agent HTML uses it.
7. A fake runner for tests: a small HTTP server on a temporary Unix socket of mode `0600`. It serves `GET /v1/info`, `GET /v1/threads`, `GET /v1/threads/events` (SSE that writes one frame each 100ms) and `POST /v1/threads/:thread/commands`.
8. If the pinned Electron does not give `initiatorOrigin`, build the fallback of section 5.3 (an IPC bridge with a `MessagePort` for each stream and a check of `event.senderFrame.origin`) and say so in the pull request.

## Why

The runner listens only on a socket that the window cannot open. The origin check is the security boundary: agent HTML in a sandboxed frame must not send a command to the runner, because a command can run code on the Mac. One origin needs no CORS header and no preflight (spec section 5.3).

## Acceptance check

- With the fake runner, the window reads `/v1/info` and the thread list through `app://app/runner`.
- A `POST` with a JSON body from the page to `app://app/runner/v1/threads/:thread/commands` gets a 2xx, with no CORS error in the console. The fake runner gets the body whole.
- A sandboxed `iframe` (`sandbox="allow-scripts"`) in the window calls `fetch('app://app/runner/v1/info')` and gets 403. The fake runner logs no request.
- The same frame sends a `no-cors` `POST` to the commands path. The fake runner logs no request.
- The agent HTML component renders a page whose script reads `document.domain` and posts it up. The value is empty, and the page cannot call the bridge.
- The SSE frames of the fake runner reach the window each 100ms, not in one batch at the end. The test reads the time of each frame.
- `bun preflight` passes.

## Tests

1. "a sandboxed frame sends a command to the runner"
2. "a request with no initiator reaches the runner"
3. "the stream reaches the window in one batch"
4. "a command body is cut or lost on the way"

## Dependencies

Issue 01.
