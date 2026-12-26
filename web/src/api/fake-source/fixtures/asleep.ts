// A thread whose Mac sleeps (thread screens spec 5.10, issue 07): its
// commands wait in the mailbox of the fake hub, so a message shows its
// delivery line. `../mailbox` serves it. A message of the phone waits there
// already, and an older one is in the conversation, so a dev build shows
// "From your phone" and the waiting command of another device (hub copy
// spec 5.8, issue 08).
import { ago, block, result, runStart, MODEL, type FakeFixture } from "./lines"

export const ASLEEP_ID = "6f3d9b27-1a4c-4e85-b0f6-2d8c5e7a1b94"

/** The phone of the owner, as the hub writes it on a command. */
const phone = {
  kind: "device",
  device: "b2e4c6a8-1d3f-4b5a-9c7e-0f2a4c6e8a1b",
  name: "Tiller on iPhone",
  client: "phone-app",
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
    {
      turn: "m1",
      ago: ago(50),
      event: {
        type: "user.message",
        text: "Check the race page at 390px.",
        from: phone,
      },
    },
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
  hub: (now) => ({
    owner: {
      runner: "runner-fake-01",
      name: "Studio Mac",
      open: false,
      heardAt: now - ago(49),
    },
    mailbox: [
      {
        state: "waiting",
        runner: "runner-fake-01",
        at: now - ago(18),
        command: {
          type: "message.send",
          id: "9a7c5e3b-2d4f-4e6a-8b1c-3d5f7a9b1c2e",
          thread: ASLEEP_ID,
          draft: {
            id: "draft-phone-1",
            text: "Also check the results table at 390px.",
          },
          how: "auto",
          from: phone,
        },
      },
    ],
  }),
}
