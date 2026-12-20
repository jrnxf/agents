# The server on the Unix socket

Wave 4. Spec: [the runner](../spec.md), sections 5.2 and 5.7. Protocol: [thread protocol](../../thread-protocol/spec.md), sections 5.4, 5.5, 5.8, 5.10 and 5.11.

## Facts

| Fact | Where |
|---|---|
| `Bun.serve` listens on a Unix socket when it gets the `unix` option with a path. `fetch` sends a request over a socket when it gets the `unix` option | Bun docs, `docs/runtime/http/server.mdx` ("Unix domain sockets") and `docs/runtime/networking/fetch.mdx`, read through context7 on 2026-12-20 |
| `Bun.serve` closes a connection that sends no bytes for 10 seconds. This holds for a quiet SSE stream too. `server.timeout(req, 0)` turns the timer off for one request | Bun docs, `docs/guides/http/sse.mdx` and `docs/runtime/http/server.mdx` (`idleTimeout`, `server.timeout`), read through context7 on 2026-12-20 |
| `fetch` with `unix` follows a redirect to another origin over TCP, not over the socket | Bun docs, `docs/runtime/networking/fetch.mdx`, read through context7 on 2026-12-20 |
| `Bun.serve` creates the socket file with mode `0755` | Measured on 2026-12-20 with Bun 1.4.3 and 1.4.5 on macOS 26.6: `stat` of the socket after `Bun.serve({ unix })` |
| A socket file stays on disk after a `kill -9` of its server. The next `Bun.serve` on that path fails with `EADDRINUSE` | Measured on 2026-12-20 with Bun 1.4.3 and 1.4.5 on macOS 26.6 |
| macOS gives a socket path at most 104 bytes (`sun_path[104]`). Bun bound a path of 146 bytes, but `curl --unix-socket` refused it: "Unix socket path too long" | `sys/un.h` of the macOS SDK, line 79. Measured on 2026-12-20 with Bun 1.4.5 and the curl of macOS 26.6 |
| The runner core gives `ready`, `command`, `state`, `follow` and `stop`. It has no list of threads | `runner/core/core.ts` (PR 442) |
| `follow` gives the frames `reset`, `entry` with its cursor, `state`, `delta` and `gone` | `runner/thread/follow.ts` (PR 442) |
| `chat/protocol` has the schema of `GET /v1/info` (`sourceInfoSchema`) and `PROTOCOL_VERSION`. It has no schema for a thread summary and no rule for how an app sends its version | `chat/protocol/version.ts`, `chat/protocol/line.ts` (the summary is a loose object there) |

## What

1. A module in `runner/server/` that serves the runner core on a Unix socket. Its folder and the core come from arguments, so a test gives a temporary folder and a core with the fake driver.
2. The socket and its folder (spec section 5.7). The steps at start, in this order:
   - The core opens the store first. The store lock proves that no other runner uses the folder (issue 06, "The store lock").
   - The socket is `runner.sock` in the data folder of the runner (spec section 5.2). See open question 1.
   - The data folder belongs to the user who runs the runner, with mode `0700`. A folder of another owner stops the start with an error. A wider mode is set to `0700` with `chmod`.
   - A path of 104 bytes or more stops the start with an error that names the path. Bun binds such a path, but a client cannot reach it (section "Facts").
   - A socket file that is left from before is removed. The store lock proves that no runner serves it. Any other kind of file at that path (a regular file, a link, a folder) stops the start with an error, and the runner removes nothing.
   - `Bun.serve` with `unix`, then `chmod` of the socket to `0600`, before the server answers its first request. The folder mode guards the short window between the bind and the `chmod`.
3. The paths of protocol section 5.11 that a runner serves and that no open question holds back:
   - `GET /v1/info`: `kind` is `runner`, with the id and the name of the runner and the versions from `PROTOCOL_VERSION`. The answer passes `sourceInfoSchema`. See open question 2.
   - `GET /v1/threads/:thread/events`: an SSE stream from `follow` of the core. The cursor comes from `after=` or from the `Last-Event-ID` header. The frames are the session frames of protocol section 5.4: `clock` first, `session` for each state, `event` with `id:` for each entry, `live` after the replay, `reset`, and the deltas. A `gone` frame ends the stream. The request turns off the idle timer with `server.timeout(req, 0)`. A reader that leaves closes the `follow`, through the `signal` of the request.
   - `POST /v1/threads/:thread/commands`: the body passes the command schema of `chat/protocol`. A body whose `thread` differs from the path is refused with `400`. The answer is the receipt of `command` of the core. A stopped thread host (`HostStopped`) answers `503`. An unknown thread answers with the refusal of the core.
   - `GET /v1/threads` and `GET /v1/threads/events`: the summaries of protocol section 5.8. The core gets a list of its threads for them. See open question 3.
4. The version check of protocol section 5.10. A request with a version that the runner does not speak gets an error that says "update the app" or "update the runner". See open question 4.
5. A start file `runner/main.ts`. It reads the data folder (spec section 5.2, or the environment variable for tests), starts the core with the Claude driver, and serves the socket. `bun runner/main.ts` runs a runner by hand. Issue 07 adds the stop, the build of the binary and the launch agent.

## Why

The app on the same Mac reads and steers threads through this server (decision 0007, item 3). The owner picked a Unix socket of mode `0600` (spec question 7.2): the file mode is the check of the owner, and no web page can reach a socket. The runner core of issue 06 has no socket, so this issue is where the owner check holds.

## Acceptance check

- A test starts the server on a temporary folder with the fake driver. It sends `thread.create` and `message.send` with `fetch` and `unix`, and reads the stream of the thread to its `result`.
- The same test reads the stream again with the cursor of its third entry. It gets the entries after that cursor, with no gap and no entry twice.
- `stat` of the socket gives mode `0600`, and `stat` of its folder gives `0700`, before the first answer.
- A runner killed with `kill -9` starts again on the same folder.
- `bun preflight` passes.

## Tests

1. "a socket left by a crash stops the next start"
2. "a regular file at the socket path is deleted at start"
3. "the socket is open to other users of the Mac" (the test checks the modes with `stat`. CI has one user, so it cannot connect as another)
4. "a socket path over 104 bytes starts a runner that no client can reach"
5. "a quiet stream closes after 10 seconds" (the test uses a clock or a short idle time, not a real wait of 10 seconds)
6. "a reader that comes back with Last-Event-ID misses an entry or gets one twice"
7. "a command whose path names another thread runs on the thread of its body"
8. "a reader that leaves keeps its follow open"

## Dependencies

Issue 06 (the runner core). Open questions 2, 3 and 4 need the owner before their parts are built. The other parts do not wait for them.

## What it does not do

- `GET /v1/threads/:thread/history` and `tail=`: they wait for protocol question 7.3.
- `PUT /v1/threads/:thread/seen`: it waits for protocol question 7.5.
- `POST /v1/attachments` and `GET /v1/attachments/:id`: the thread host refuses a draft with attachments today (issue 06, item 2).
- The pass of requests from the renderer of Electron to the socket. The main process of the shell does it (decision 0010). The desktop shell spec owns it, and it decides which paths it passes on.
- The sign-in of a request. On the socket, the file mode is the check. The sign-in spec covers the hub.
- The launch agent, the stop on `SIGTERM` and the binary: issue 07.

## Open questions

Each one is costly to undo, so the builder asks the owner before building it.

1. **Where the socket lives.** Pick: `runner.sock` in the data folder of the runner, and the data folder gets mode `0700`. The store file is then also closed to other users, which costs nothing. The other way: a folder of its own for the socket, such as `run/` in the data folder. The path is part of the shell: an app of an older version looks for the socket there.
2. **The id and the name of the runner.** `GET /v1/info` needs both, and the store has no place for them. The hub will pair with this id (the sign-in spec). Pick: a UUID that the runner makes at its first start, kept in a new table `runner` of the store, as step 2 of its schema. The name is the computer name of the Mac (`scutil --get ComputerName`), read at each start. A change of the id after a pairing breaks the pairing.
3. **The schema of a thread summary.** Protocol section 5.8 lists its fields, but `chat/protocol` has no schema for it. The wire is frozen, so a change goes through the protocol spec (decision 0014, decision 5). Pick: add `threadSummarySchema` to `chat/protocol` with the fields of section 5.8, in a protocol change of its own before the two list paths. A field is additive (protocol rule 7). A wrong field is not.
4. **How an app sends its version.** Protocol section 5.10 says that an app sends its version with each request, but not how. Pick: a header `Protocol-Version: <n>`, because the SSE stream and a `fetch` both take a header, and `EventSource` does not need it here (no browser reaches the socket). A request with no header counts as version 1 until a version 2 exists. The hub must read the same header, so this is a protocol change too.
