# The notifications and the Dock badge

Wave 3. Spec: [the desktop shell](../spec.md), sections 5.1 and 5.18. The owner's answer of 2026-12-20 sets the defaults (spec section 7).

## What

1. The shared core gives an event when a thread starts to need you (the set of issue 04), and when a turn ends (the state name goes from `running` to `idle`).
2. The window decides: "needs you" alerts unless the window has focus and that thread is open. A turn end alerts only when the app is not in front, by default. The switches of issue 10 can change both.
3. The window asks the main process through `notify` of the preload. The main process shows an Electron `Notification` with the title of the thread and one line: "Wants to push to main" for an approval, "Failed", or "Done". The runner sets no `failed` yet, so a runner thread sends no "Failed" alert until that gap closes (spec section 5.24). A question from the agent is a gap. Its line "Asks a question" comes when the drivers spec adds the question.
4. A click on an alert opens the window on that thread, through `onGo` of the preload.
5. The window sends the count and the threads that need you through `setNeedsYou`. The main process sets the Dock badge to the count, with no badge at 0. Issues 11 and 16 read the same data.
6. One alert for each change. A reconnect that replays the summaries does not alert again.
7. The window is hidden, not closed, when the owner closes it (issue 01). So alerts and the badge go on with no window in view.
8. The fake runner of issue 02 takes a script of summaries from the test. It writes each one on `GET /v1/threads/events`, and replays the last set after a restart. So a test can move a thread into `waiting`. Issue 07 reuses the script.
9. The main process listens for the `failed` event of each `Notification` and logs it. Since Electron 42, an unsigned app gets `failed` and shows no alert (spec section 2).

## Why

The owner leaves the app while agents work. An alert brings them back when a thread waits. Codex keeps approval alerts separate from turn-end alerts, and alerts on a turn end in the background (spec section 2).

## Acceptance check

- With the fake runner and the window in the background, a thread that starts to need you shows one alert. A click opens the window on the thread route, and the URL holds the thread id. Before the thread view of the thread screens lands, the check reads the URL only.
- With the window in front on that thread, no alert shows.
- With the window closed, a thread that starts to need you still shows one alert, and the badge counts it.
- A restart of the fake runner that replays the same summaries shows no new alert.
- The Dock badge reads the needs-you count of the shared core (issue 04), and clears at 0. A unit test of the main process reads `app.dock.getBadge()`. The unit test mocks the `electron` module, as issue 01 does, and runs on Linux. Record the macOS check on a Mac in the pull request.
- On a Mac, record in the pull request whether an alert shows from the dev build (`bun run desktop`), and whether the main process logs `failed`. Issue 14 records the same for the unsigned package.
- `bun preflight` passes.

## Tests

1. "a reconnect alerts again for the same thread"
2. "an alert shows for the thread the owner is reading"
3. "the badge stays after the last approval is answered"
4. "closing the window stops the alerts"

## Dependencies

Issues 02 and 04.
