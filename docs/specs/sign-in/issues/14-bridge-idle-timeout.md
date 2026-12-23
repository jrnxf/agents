# The bridge ends a request whose source stops taking its body

Status: built in PR 668.

A follow-up of issue 10 (the hub bridge). Spec: [sign-in and pairing](../spec.md), section 5.7 ("The window reaches the hub through the main process"). Code: `desktop/main/bridge.ts`, the relay of a request body to the runner or the hub.

Severity: low. Only a hub that the owner paired, or the runner of the Mac, can cause it. A source that never takes the body leaves the request with no answer, and an upload to the hub holds part of the shared 52 MiB budget of the bridge.

## What was wrong

PR 668 starts the answer timer at the flush of the body, so that a slow upload does not count. A flush never comes when the source takes the TCP connection and then hangs before the TLS handshake, when the host drops the SYN, or when the source stops reading. Such a request got no answer.

Main answered 504 for a small body. The buffers took the body, so the end of the body stream came at once, and the answer timer ran. Main hung only for a body too large for the buffers of the request and the socket.

## What

The scope is each request with a body, to the runner or to the hub.

1. The bridge writes the body in slices of 64 KiB. A slice is a view of the chunk, not a copy. Electron gives a file as one chunk, and one write of it all would show no progress until its end.
2. While a write waits for the source, a send timer runs. Each write that the socket takes starts it again. So a slow link that still moves bytes is not cut while the body goes out. The flush comes when the last bytes enter the socket buffers, so the source may still be reading them after it. Item 4 covers that time.
3. On a stall, the bridge closes the socket to the source, gives the bytes of the request back to the budget, and answers 504, as for the answer timer.
4. At the flush of the body, the answer timer takes over with the longer of `ANSWER_TIMEOUT_MS` and `SEND_IDLE_TIMEOUT_MS`, so 60s. nginx `proxy_read_timeout` (default 60s) also starts once the request has gone out. A request with no body starts the answer timer at once with `ANSWER_TIMEOUT_MS`, 10s, as before.
5. The send timer is `SEND_IDLE_TIMEOUT_MS`, 60s, as nginx does. Comparable proxies:
   - nginx `proxy_send_timeout`: "a timeout for transmitting a request to the proxied server ... only between two successive write operations". Default 60s.
   - nginx `client_body_timeout`: the same rule for reading the body of a client, also between two successive reads. Default 60s.
   - Envoy `stream_idle_timeout` (HTTP connection manager): ends a stream with no activity in either direction. Default 5m.

## Acceptance check

- A test with a hub that takes the connection and never reads, and a short send timer, gets 504. With no send timer, it gets no answer.
- A test with a hub that reads one 24 MiB chunk after 1s, and an answer timer of 500ms, gets 201.
- A request with a body to a host that drops the SYN gets 504 after the send timer.
- A test with a hub that reads a 64 KiB body after 800ms, and an answer timer of 300ms, gets 201. The body fits the socket buffers, so the flush comes at once. With only the answer timer after the flush, it gets 504 at 300ms.

## Tests

In `desktop/main/bridge.test.ts`:

1. "an upload to a hub that takes the connection and never reads gets 504"
2. "a large upload to a slow hub reaches it, and the timer waits for the body"
3. "an upload that fits the socket buffers, to a hub that reads it after the answer timer, gets 201"
