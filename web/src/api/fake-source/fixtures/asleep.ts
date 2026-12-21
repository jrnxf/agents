// A thread whose Mac sleeps (thread screens spec 5.10, issue 07): its
// commands wait in the mailbox of the fake hub, so a message shows its
// delivery line. `../mailbox` serves it.
import {
  ago,
  block,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
} from "./lines"

export const ASLEEP_ID = "6f3d9b27-1a4c-4e85-b0f6-2d8c5e7a1b94"

export const asleep: FakeFixture = {
  id: ASLEEP_ID,
  start: {
    title: "Check the race page at phone width",
    place: { repository: "example/race-timer", branch: "fix/race-width" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message("m1", ago(50), "Check the race page at 390px."),
    runStart("m1", ago(50)),
    ...block(
      "m1",
      1,
      "text",
      "The race page fits at 390px.\n\nThe timer keeps one line.",
      ago(49, 40),
      ago(49, 30),
    ),
    result("m1", ago(49, 30)),
  ],
}
