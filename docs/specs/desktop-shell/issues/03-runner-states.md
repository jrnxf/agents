# The runner states

Status: built in PR 478.

PR 497 fixed the states during a stop, removal or update. A reader that reconnects mid-step still gets no snapshot.

Wave 5. Spec: [the desktop shell](../spec.md), section 5.5.

## What

1. The main process tracks the socket: starting, not running, restarting. It answers `GET app://app/runner/v1/info` with 503 and a JSON body `{ "reason": … }` when the socket does not answer. The reason is `starting`, `stopping`, `updating`, `not-running` or `removed`. In this issue the main process gives `starting` and `not-running` from the socket alone. Issue 15 gives each reason from the functions of runner issue 07.
2. The shared core turns the answer of `/v1/info`, the 503 reason and each failed request into a connection state of the source.
3. The window shows the states of the table of section 5.5. Starting shows skeleton rows and "Starting the runner…". Stopping and Updating show their line, and each Mac row keeps its last state with a muted mark. Not running shows the banner "The runner is not running." with "Start the runner". Removed shows the banner "The runner is removed from this Mac." with "Install the runner". A dropped stream shows "Reconnecting…" after 5s. Once the runner has answered `/v1/info` one time, a `starting` shows as Restarting, so the Mac rows stay. Starting holds only until the first answer. A version that does not match shows its banner. No state shows a blank list.
4. On a drop, each stream starts again from its cursor. The fetch reader of `chat/client/session-stream.ts` sends the cursor in the `Last-Event-ID` header, in place of the `lastEventId` query parameter of today (spec section 5.3, item 11). Protocol section 5.4 and runner issue 08 read the header. `chat/server/stream.ts` reads it first, so the host threads keep their cursor.
5. The fake runner of issue 02 reads the cursor only from `after=` or the `Last-Event-ID` header, as runner issue 08 does (its item 3).
6. "Start the runner" and "Install the runner" call `startRunner()` of the preload (spec section 5.1). In this issue the call only logs. Issue 15 makes it call `start()` of runner issue 07. Until then, the reasons `stopping`, `updating` and `removed` are drawn from a fake reason in tests only.
7. The browser build shows none of these states (spec section 5.4).

## Why

A window that shows an empty list when the runner is down tells the owner that no thread exists. Docker Desktop names the state of its engine and gives one button (spec section 2). The banners sit over the list of issue 05 and read the source list of issue 04. The install needs the package of issue 14, so it is issue 15.

## Acceptance check

- With the fake runner of issue 02 stopped, the window shows "The runner is not running." within 10s. With it started, the threads show.
- Kill the fake runner in the middle of a stream and start it again within 30s. "Reconnecting…" shows after 5s, then the threads. The fake runner logs the cursor of the reconnect request, and it is the id of the last frame.
- The reconnect request carries the cursor in the `Last-Event-ID` header, and has no `lastEventId` query parameter. A fake runner that reads only `after=` and the header, as runner issue 08 does, replays no frame twice.
- A fake `/v1/info` with a version range above the app shows "Update the app to read this runner."
- After the threads show, kill the fake runner, and let the main process report `starting`. Each Mac row keeps its last state with a muted mark, and no skeleton row shows.
- A fake 503 with the reason `removed` shows the banner "The runner is removed from this Mac." with "Install the runner". A fake 503 with the reason `stopping` shows "Stopping the runner…" and keeps the Mac rows.
- The browser build with the runner socket missing shows no banner.
- `bun preflight` passes.

## Tests

1. "the list is empty while the runner is down"
2. "a restart of the runner loses the events in between"
3. "a version mismatch shows a blank screen"
4. "a crash of the runner swaps the Mac rows for skeleton rows"

## Dependencies

Issues 02, 04 and 05.
