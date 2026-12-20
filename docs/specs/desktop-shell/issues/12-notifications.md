# The notifications and the Dock badge

Wave 4. Spec: [the desktop shell](../spec.md), section 5.18. Open question: 7.2.

## What

1. The shared core gives an event when a thread gets the "needs you" mark, and when a turn ends (the state name goes from `running` to `idle`).
2. The window decides: "needs you" alerts unless the window has focus and that thread is open. A turn end alerts only when the app is not in front, by default. The switches of issue 10 can change both.
3. The window asks the main process through the preload. The main process shows an Electron `Notification` with the title of the thread and one line: "Wants to push to main" for an approval, "Failed", or "Done". A question from the agent is a gap. Its line "Asks a question" comes when the drivers spec adds the question.
4. A click on an alert opens the window on that thread.
5. The Dock badge is the "needs you" count, with no badge at 0.
6. One alert for each change. A reconnect that replays the summaries does not alert again.

## Why

The owner leaves the app while agents work. An alert brings them back when a thread waits. Codex keeps approval alerts separate from turn-end alerts, and alerts on a turn end in the background (spec section 2).

## Acceptance check

- With the fake runner and the window in the background, a thread that gets the mark shows one alert. A click opens the window on that thread.
- With the window in front on that thread, no alert shows.
- A restart of the fake runner that replays the same summaries shows no new alert.
- The Dock badge reads the count of the filter, and clears at 0.
- `bun preflight` passes.

## Tests

1. "a reconnect alerts again for the same thread"
2. "an alert shows for the thread the owner is reading"
3. "the badge stays after the last approval is answered"

## Dependencies

Issues 02 and 04.
