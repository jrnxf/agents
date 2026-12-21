// The control states of the composer (thread screens issue 02): a session
// that takes no message while a turn runs, a turn that cannot stop, and a
// thread that takes files. The runner sends none of them yet, so these
// threads show each state in the fake source.
import { ago, message, run, runStart, MODEL, type FakeFixture } from "./lines"

export const SEND_OFF_ID = "2e6f9a14-8b3c-4d71-a5e0-3f9c1b7d2a68"
export const NO_CANCEL_ID = "7d1b4c95-0a2e-4f83-b6d9-8e5a3c2f1b47"
export const TAKES_FILES_ID = "a3c85e2d-6f19-4b07-9d4a-1e7b2f8c5d36"

/** `can.send: false` with a reason: the field and Send are off, Stop is on. */
export const sendOff: FakeFixture = {
  id: SEND_OFF_ID,
  start: {
    title: "Move the timer to a worker",
    place: { repository: "example/race-timer", branch: "feat/timer-worker" },
    provider: "claude",
    model: MODEL,
    permissionMode: "auto",
  },
  state: "running",
  can: { send: false },
  reason: "The session takes messages again after this turn.",
  lines: [
    message("o1", ago(2), "Move the split timer to a web worker."),
    runStart("o1", ago(2)),
    ...run("o1", 1, "bun test timer", ago(1, 40)),
  ],
}

/** `can.cancel: false` while a turn runs: Send queues, and no Stop shows. */
export const noCancel: FakeFixture = {
  id: NO_CANCEL_ID,
  start: {
    title: "Check the start list on a phone",
    place: { repository: "example/race-timer", branch: "main" },
    provider: "claude",
    model: MODEL,
    permissionMode: "auto",
  },
  state: "running",
  can: { cancel: false },
  lines: [
    message("n1", ago(1), "Check the start list at 390px."),
    runStart("n1", ago(1)),
    ...run("n1", 1, "bun run build", ago(0, 50)),
  ],
}

/** `can.attachments`: the plus button takes images and files. */
export const takesFiles: FakeFixture = {
  id: TAKES_FILES_ID,
  start: {
    title: "Match the results page to a sketch",
    place: { repository: "example/race-timer", branch: "feat/results" },
    provider: "claude",
    model: MODEL,
    permissionMode: "auto",
  },
  state: "idle",
  can: {
    attachments: { kinds: ["image", "file"], maxBytes: 5 * 1024 * 1024 },
  },
  lines: [],
}
