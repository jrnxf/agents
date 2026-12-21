# The bridge to the runner

Status: built in PR 461.

The bridge serves the local runner. Access through a hub still needs sign-in and pairing.

Wave 2. Spec: [the desktop shell](../spec.md), section 5.3. Runner: [section 5.7](../../runner/spec.md).

## What

1. The handler of the `app` scheme of issue 01 sends each path under `/runner/` to the runner. The scheme keeps its privileges of issue 01, with no `corsEnabled`: the page and the runner paths share one origin.
2. For `/runner/`, the handler checks `request.initiatorOrigin` first. It answers 403, with no call to the socket, when the initiator is not exactly `app://app`. That covers `null` (a sandboxed frame) and an absent initiator (a request that the browser started itself).
3. The handler also answers 403 when the `Sec-Fetch-Dest` header is `document`, `iframe`, `frame`, `object`, `embed`, `script`, `style`, `worker`, `sharedworker` or `serviceworker`. Record in the pull request whether Chromium sends this header on the `app` scheme.
4. An allowed request loses the `/runner` prefix and goes to the socket of the runner with `http.request({ socketPath })`: the method, the path, the headers and the body. The answer streams back with no buffer.
5. Each `/runner/` answer gets `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`.
6. When the window cancels a fetch, or the answer stream closes, the handler destroys the request to the socket.
7. The main process denies each `will-navigate` and each `will-frame-navigate` to a URL under `app://app/runner/`, in any frame.
8. The path of the socket is one constant of the shell, in the data folder of the runner (runner spec section 5.7). A test passes another path.
9. The web UI reads the runner at the base URL `app://app/runner`, through the same client code as the hub. Its stream reader is the fetch reader of `chat/client/session-stream.ts`.
10. Agent HTML renders only in a sandboxed `iframe` without `allow-same-origin`. A small component in `web/` does this, and each screen that shows agent HTML uses it. The component fetches the HTML through the bridge, and passes it to the frame as `srcdoc`. It never sets `src` to a runner URL, because the bridge and the navigation lock refuse that load. The real runner serves no attachment yet (runner issue 08), so the component has no real input until it does.
11. A fake runner for tests: a small HTTP server on a temporary Unix socket of mode `0600`. It serves `GET /v1/info`, `GET /v1/threads`, `GET /v1/threads/events` (SSE that writes one frame each 100ms), `POST /v1/threads/:thread/commands`, and `GET /v1/attachments/:id`, which serves an HTML page for the tests. It logs each request and each closed connection.
12. If the pinned Electron does not give `initiatorOrigin`, build the fallback of section 5.3 (an IPC bridge with a `MessagePort` for each stream and a check of `event.senderFrame.origin`) and say so in the pull request.

## Why

The runner listens only on a socket that the window cannot open. The origin check is the security boundary: agent HTML in a sandboxed frame must not send a command to the runner, because a command can run code on the Mac. An answer of the runner, such as an HTML attachment, must never open as a page of `app://app`. Such a page would pass the origin check. The text of an agent is not trusted, and a link in it can point at a runner path. One origin needs no CORS header and no preflight (spec section 5.3).

## Acceptance check

- With the fake runner, the window reads `/v1/info` and the thread list through `app://app/runner`.
- A `POST` with a JSON body from the page to `app://app/runner/v1/threads/:thread/commands` gets a 2xx, with no CORS error in the console. The fake runner gets the body whole.
- A sandboxed `iframe` (`sandbox="allow-scripts"`) in the window calls `fetch('app://app/runner/v1/info')`. The Content Security Policy of issue 01 blocks an inline script in the frame, so the test runs each call of a frame in the context of that frame through the DevTools protocol. It gets no 2xx (403 or a network error), and the fake runner logs no request.
- The same frame sends a `no-cors` `POST` to the commands path. The fake runner logs no request.
- A markdown link in the window to `app://app/runner/v1/attachments/<id>` of an HTML attachment opens nothing when clicked. The window stays on its page, and no script of the attachment runs.
- `location.href = 'app://app/runner/v1/attachments/<id>'` in the window leaves the window on its page.
- A `<script src="app://app/runner/v1/attachments/<id>">` that the test adds to the window through the DevTools protocol does not run, and the fake runner logs no request.
- A fetch of an attachment from the page carries `Content-Security-Policy: sandbox` and `X-Content-Type-Options: nosniff`.
- The agent HTML component fetches an HTML attachment of the fake runner and renders it through `srcdoc`. The script of the attachment does not run, and the console shows a refusal of the Content Security Policy. `document.domain`, read in the context of the frame through the DevTools protocol, is empty. A fetch to the bridge from that context gets no 2xx. The frame has no `src` attribute.
- The SSE frames of the fake runner reach the window each 100ms, not in one batch at the end. The test reads the time of each frame.
- A test aborts a fetch of the stream. The fake runner logs the closed connection within 1s.
- `bun preflight` passes.

## Tests

1. "a sandboxed frame sends a command to the runner"
2. "a request with no initiator reaches the runner"
3. "an HTML answer of the runner opens as a page of the app"
4. "the stream reaches the window in one batch"
5. "an aborted fetch leaves the runner stream open"
6. "a command body is cut or lost on the way"

## Dependencies

Issue 01.
