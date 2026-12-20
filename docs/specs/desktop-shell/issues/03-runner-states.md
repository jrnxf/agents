# The runner states

Wave 5. Spec: [the desktop shell](../spec.md), section 5.5.

## What

1. The main process tracks the socket: starting, not running, restarting. It answers `GET app://app/runner/v1/info` with 503 and a JSON body `{ "reason": … }` when the socket does not answer. The reason is `starting` or `not-running`. Issue 15 adds `requires-approval` from the login item.
2. The shared core turns the answer of `/v1/info`, the 503 reason and each failed request into a connection state of the source.
3. The window shows the states of the table of section 5.5. Starting shows skeleton rows and "Starting the runner…". Not running shows the banner "The runner is not running." with "Start the runner". The reason `requires-approval` shows its banner with "Open Login Items". A dropped stream shows "Reconnecting…" after 5s. A version that does not match shows its banner. No state shows a blank list.
4. On a drop, each stream starts again from its cursor. The fetch reader sends it as the `lastEventId` query parameter (spec section 5.24).
5. "Start the runner" calls `startRunner()` of the preload (spec section 5.1). In this issue the call only logs. Issue 15 makes it start the agent. "Open Login Items" calls `openLoginItems()`, which issue 15 adds. Until then, the button is drawn from a fake reason in tests only.
6. The browser build shows none of these states (spec section 5.4).

## Why

A window that shows an empty list when the runner is down tells the owner that no thread exists. Docker Desktop names the state of its engine and gives one button (spec section 2). The banners sit over the list of issue 05 and read the source list of issue 04. The login item needs the package of issue 14, so it is issue 15.

## Acceptance check

- With the fake runner of issue 02 stopped, the window shows "The runner is not running." within 10s. With it started, the threads show.
- Kill the fake runner in the middle of a stream and start it again within 30s. "Reconnecting…" shows after 5s, then the threads. The fake runner logs the cursor of the reconnect request, and it is the id of the last frame.
- A fake `/v1/info` with a version range above the app shows "Update the app to read this runner."
- A fake 503 with the reason `requires-approval` shows the banner "Allow the runner in System Settings to run threads on this Mac."
- The browser build with the runner socket missing shows no banner.
- `bun preflight` passes.

## Tests

1. "the list is empty while the runner is down"
2. "a restart of the runner loses the events in between"
3. "a version mismatch shows a blank screen"

## Dependencies

Issues 02, 04 and 05.
