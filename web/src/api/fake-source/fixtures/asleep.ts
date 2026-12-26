// A thread whose Mac sleeps (thread screens spec 5.10, issue 07): its
// commands wait in the mailbox of the fake hub, so a message shows its
// delivery line. `../mailbox` serves it. A message of the phone waits there
// from the start, and an older one is in the log (hub copy issue 08).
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

/** The phone of the owner, as the hub writes it in `from`. */
const PHONE = {
  kind: "device",
  device: "0c5e8f21-7d3a-4b96-a1e4-58f9c2d7b6a3",
  name: "Pixel",
  client: "web",
}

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
    {
      turn: "m2",
      ago: ago(40),
      event: {
        type: "user.message",
        text: "Also check the timer at 320px.",
        from: PHONE,
      },
    },
    runStart("m2", ago(40)),
    ...block(
      "m2",
      2,
      "text",
      "The timer fits at 320px too.",
      ago(39, 50),
      ago(39, 40),
    ),
    result("m2", ago(39, 40)),
  ],
  // The Mac sleeps: its line to the hub is closed until a send wakes it.
  lineOpen: false,
  mailbox: (now) => [
    {
      command: {
        type: "message.send",
        id: "a4b7e2c9-3f1d-4e58-9c6a-7b2d8e1f0a35",
        thread: ASLEEP_ID,
        draft: { id: "phone-draft-1", text: "Run the race page tests too." },
        how: "auto",
        from: PHONE,
      },
      // Not the runner of the fake: the fake mailbox sends the commands of a
      // runner in order, and it never sends this one, so a later message of
      // this thread would wait behind it for good. The real hub sends it
      // first when the Mac wakes, and a new message goes after it.
      runner: "runner-fake-asleep",
      at: now - ago(180),
      state: "waiting",
    },
  ],
}
