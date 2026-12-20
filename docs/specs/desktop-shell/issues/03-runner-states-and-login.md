# The runner states and the start at login

Wave 3. Spec: [the desktop shell](../spec.md), sections 5.5 and 5.6.

## What

1. The main process tracks the socket: starting, not running, restarting, version. It answers `GET app://app/runner/v1/info` with 503 and the reason when the socket does not answer.
2. The shared core turns the answer of `/v1/info` and each failed request into a connection state of the source.
3. The window shows the states of the table of section 5.5: skeleton rows and "Starting the runner…", the banner "The runner is not running." with "Start the runner", the banner for `requires-approval` with "Open Login Items", "Reconnecting…" after 5s of a dropped stream, and the version banners. No state shows a blank list.
4. On a drop, each stream starts again from its cursor with `Last-Event-ID`.
5. The app bundles the runner and its launchd plist in `Contents/Library/LaunchAgents`. At first start it calls `app.setLoginItemSettings({ openAtLogin: true, type: 'agentService', serviceName })`.
6. It reads the status with `app.getLoginItemSettings({ type: 'agentService', serviceName })`, with the same `serviceName`. Without these options, the call reads the app, not the runner.
7. "Start the runner" calls `launchctl kickstart` on the agent through the main process.
8. Prove that a runner made with `bun build --compile` runs from the bundle under the agent. If it does not, name the other way in the pull request and stop.

## Why

A window that shows an empty list when the runner is down tells the owner that no thread exists. Docker Desktop names the state of its engine and gives one button (spec section 2). The owner decided that the runner starts at login. The app installs it, so the owner runs no command.

## Acceptance check

- With the fake runner of issue 02 stopped, the window shows "The runner is not running." within 10s. With it started, the threads show.
- Kill the fake runner in the middle of a stream and start it again within 30s. "Reconnecting…" shows after 5s, then the threads. The fake runner logs the `Last-Event-ID` of the last frame.
- A fake `/v1/info` with a version range above the app shows "Update the app to read this runner."
- On a signed build, `getLoginItemSettings({ type: 'agentService', serviceName })` reports `enabled` or `requires-approval` after the first start. On an unsigned dev build, the banner says "not running" until `bun run runner` starts it. Record which one ran in the pull request.
- `bun preflight` passes.

## Tests

1. "the list is empty while the runner is down"
2. "a restart of the runner loses the events in between"
3. "a version mismatch shows a blank screen"

## Dependencies

Issue 02.
