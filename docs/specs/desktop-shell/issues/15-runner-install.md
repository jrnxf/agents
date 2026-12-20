# The runner install

Wave 6. Spec: [the desktop shell](../spec.md), sections 5.5, 5.6 and 5.14. Runner: [section 6, item 2](../../runner/spec.md), and [issue 07](../../runner/issues/07-launch-agent.md).

## What

The runner build owns the code of the install, the start, the stop, the remove, the update and the watch (runner issue 07, items 4 and 5). This issue wires the main process to those functions and builds the preload calls. It runs no `launchctl` of its own.

1. The package of issue 14 carries the runner binary that runner issue 07 builds (its item 2). The main process passes its path to `install` as the bundled binary.
2. At each start of a package, the main process calls `ensure()`, then `watch(onChange)`. It maps their reports to the 503 reasons of the bridge (issue 03): `starting` and `not-running`. After a crash, `watch()` reports `starting` while launchd starts the runner again. The window shows that as Restarting, because the runner has answered `/v1/info` before (issue 03, item 3). While "the owner removed the runner" holds, it calls neither, and the reason is `removed`. A dev build calls neither (spec section 5.6).
3. `startRunner()` calls `start()`. It replaces the log of issue 03.
4. `stopRunner()` calls `stop()`. The reason is `stopping` until it ends, then `not-running`.
5. `removeRunner()` calls `uninstall()`. The reason is then `removed`.
6. At each start, the main process calls the update of runner issue 07, item 5. `getRunnerUpdate()` and `onRunnerUpdate(callback)` give its state: none, waiting for turns, or updating. `updateRunnerNow()` passes the ask of the owner on. The reason is `updating` while the update holds the state `updating` of runner issue 07.
7. `showRunnerLog()` shows `runner.log` in `Library/Logs/agents` of the home folder (runner issue 07, item 6) with `shell.showItemInFolder`. The main process builds the path from the home folder.
8. Record in the pull request whether macOS asked the owner to allow the agent (Background Task Management), and whether the install works from the unsigned package of issue 14. If macOS can hold the agent back, add a reason and a banner from what the build saw (spec section 5.5).

Settings (issue 10) draws the buttons of the runner. The banners of issue 03 draw the reasons.

## Why

The owner decided that the runner starts at login (runner spec section 6, item 2). The app installs it, so the owner runs no command. Runner issue 07 already measured the edge cases of `launchctl`: status 5 from `bootstrap`, status 113 from a `kickstart` of a service that is not loaded, and the wait after `bootout`. A second build of the same steps in the shell would drift from it. The calls need the package of issue 14 for a bundled binary.

## Acceptance check

- On a Mac, the first start of the package of issue 14 installs the runner. The binary sits in the data folder of the runner, no path of the plist points inside the bundle, and the window shows the threads.
- After "Stop the runner", the window shows "Stopping the runner…", then "The runner is not running." A new start of the app leaves the runner down.
- After that stop, "Start the runner" starts it, and the window shows the threads within the limit of `ensure()` (the throttle time plus 10s).
- After "Remove the runner", the plist and the binary are gone, the store stays, and the banner says "The runner is removed from this Mac." "Install the runner" brings it back with the same threads.
- A package with a newer runner, while a turn of the fake driver runs, shows "A runner update waits for the running turns to end." The runner restarts only after the turn ends. In a second run, "Update now" restarts it at once.
- A package with the same runner restarts nothing.
- "Show in Finder" shows the log file of the runner.
- The tests of the main process run on Linux, with the `electron` mock of issue 01, a fake of the functions of `runner/launchd/` and the fake runner of issue 02. Record the macOS version of the checks on a Mac in the pull request. No CI job on a macOS runner is added.
- `bun preflight` passes.

## Tests

1. "Start the runner fails after a stop" (the fake of `runner/launchd/` must log a call of `start()`, and the main process must run no `launchctl`)
2. "an update of the app with the same runner restarts the runner"
3. "a removed runner comes back at the next start of the app"

## Dependencies

Issues 03 and 14. Runner issue 07 (the functions of `runner/launchd/`), and for a real Mac the owner's answer to its open question 1. Until runner issue 07 lands, the main process calls a fake with the same functions.
