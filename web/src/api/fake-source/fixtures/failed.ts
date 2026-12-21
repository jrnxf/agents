// A thread whose turn failed (desktop shell issue 06): the state `failed`.
// With entries past the seen mark and no tail stream, part 3 of its row in
// the full list shows "The run failed" with "Retry". The thread view ends
// the turn with the error of its result.
import {
  ago,
  block,
  edit,
  message,
  result,
  runStart,
  MODEL,
  type FakeFixture,
  type Line,
} from "./lines"

/** The result with the words that the runner gives a failed turn. */
function failedResult(line: Line, error: string): Line {
  return { ...line, event: { ...line.event, errors: [error] } }
}

export const FAILED_ID = "c3f81e07-5b2a-4d96-8e14-7a0b9d6f2c58"

export const failed: FakeFixture = {
  id: FAILED_ID,
  start: {
    title: "Retry the upload when the network drops",
    place: { repository: "example/race-timer", branch: "fix/upload-retry" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "failed",
  lines: [
    message(
      "f1",
      ago(64),
      "Retry the result upload when the network drops, with a backoff.",
    ),
    runStart("f1", ago(64)),
    ...edit("f1", 1, "src/upload/retry.ts", ago(63, 30), ago(63, 10)),
    ...block(
      "f1",
      2,
      "text",
      "The test “resumes after a drop” still times out on a slow network.",
      ago(62),
      ago(61, 50),
    ),
    failedResult(
      result("f1", ago(61, 40), "error"),
      "The Claude Code process ended with no result.",
    ),
  ],
  gaps: (now) => ({
    stateSince: now - ago(61, 40),
    latestEvent: "The test “resumes after a drop” times out on a slow network.",
    pullRequests: [],
    uncommitted: { files: 2, added: 31, removed: 4 },
    toPush: null,
  }),
}
