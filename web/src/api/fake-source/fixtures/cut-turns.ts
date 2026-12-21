// The turns that a restart of the runner cut (thread screens spec 5.9,
// issue 07): a turn that the runner resumed, with the resumed turn below
// its line, then a turn that waits for the owner. A second thread ends
// with a turn that the runner could not continue, with "Retry".
import {
  ago,
  block,
  message,
  read,
  result,
  run,
  runStart,
  MODEL,
  type FakeFixture,
  type Line,
} from "./lines"

export const CUT_WAITS_ID = "4b8e2f61-9c3a-4d07-a5e1-7f2c6b9d0e38"
export const CUT_RETRY_ID = "d17a3c59-2e8b-4f64-9a0d-5c1e7b3f8a26"

/** The `result` that the runner writes for a turn that a restart cut. */
function cut(turn: string, at: number, subtype: string): Line {
  const base = result(turn, at, "error")
  return {
    ...base,
    event: { ...base.event, subtype, terminalReason: "runner_restart" },
  }
}

/** The two `run.start` entries of a resumed turn: the runner's, the driver's. */
function resumed(turn: string, at: number): Line[] {
  const start = runStart(turn, at)
  return [{ ...start, event: { ...start.event, resumed: true } }, start]
}

export const cutWaits: FakeFixture = {
  id: CUT_WAITS_ID,
  start: {
    title: "Keep the split times after a reload",
    place: { repository: "example/race-timer", branch: "fix/split-reload" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message("r1", ago(30), "Keep the split times when the page reloads."),
    runStart("r1", ago(30)),
    ...read(
      "r1",
      1,
      "src/routes/race/split-timer.tsx",
      ago(29, 50),
      ago(29, 49),
    ),
    ...run("r1", 2, "bun test split", ago(29, 40)),
    cut("r1", ago(29, 10), "runner_restart_resume"),
    ...resumed("r2", ago(29)),
    ...run("r2", 3, "bun test split", ago(28, 50), ago(28, 30)),
    ...block(
      "r2",
      4,
      "text",
      "The splits now live in session storage.\n\nA reload reads them back before the first render.",
      ago(28, 20),
      ago(28, 10),
    ),
    result("r2", ago(28, 10)),
    message("r3", ago(12), "Also keep them when the tab closes."),
    runStart("r3", ago(12)),
    ...run("r3", 5, "bun test split", ago(11, 50), ago(11, 30)),
    cut("r3", ago(11), "runner_restart_approval"),
  ],
}

export const cutRetry: FakeFixture = {
  id: CUT_RETRY_ID,
  start: {
    title: "Sort the start list by bib",
    place: { repository: "example/race-timer", branch: "feat/bib-sort" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "idle",
  lines: [
    message("n1", ago(8), "Sort the start list by bib number."),
    runStart("n1", ago(8)),
    ...read("n1", 1, "src/routes/start-list.tsx", ago(7, 50), ago(7, 49)),
    cut("n1", ago(7, 30), "runner_restart_no_session"),
  ],
}
