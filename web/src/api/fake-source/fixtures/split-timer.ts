// A thread with three finished turns and one that runs: the call of the
// running turn started 8s before the fake source. The second turn waited
// 40s for an approval, which its fold leaves out.
import {
  ago,
  block,
  callEnd,
  edit,
  message,
  read,
  result,
  run,
  runStart,
  search,
  MODEL,
  type FakeFixture,
} from "./lines"

export const SPLIT_TIMER_ID = "0f3c6a52-1d4e-4b7a-9c21-6a8e3f5d7b10"

export const splitTimer: FakeFixture = {
  id: SPLIT_TIMER_ID,
  start: {
    title: "Fix the split timer stuck when the first rider's clock runs out",
    place: {
      repository: "example/race-timer",
      branch: "fix/split-timer",
      folder: "/home/user/race-timer",
    },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "running",
  lines: [
    message(
      "t1",
      ago(52),
      "Read the race timing code and tell me how a split ends.",
    ),
    runStart("t1", ago(52)),
    ...read(
      "t1",
      1,
      "/home/user/race-timer/README.md",
      ago(51, 58),
      ago(51, 56),
    ),
    ...search("t1", 2, "closeSplit", ago(51, 54), ago(51, 50)),
    ...read(
      "t1",
      3,
      "/home/user/race-timer/src/split-clock.ts",
      ago(51, 48),
      ago(51, 45),
    ),
    ...block(
      "t1",
      4,
      "thinking",
      "The tick drives the split, so I read the tick next.",
      ago(51, 44),
      ago(51, 30),
    ),
    ...read(
      "t1",
      5,
      "/home/user/race-timer/src/tick.ts",
      ago(51, 28),
      ago(51, 20),
    ),
    ...block(
      "t1",
      6,
      "text",
      "A split ends in `closeSplit` when the rider crosses the line.\n\nThe clock tick drives it every 100ms. Nothing closes a split when a rider never crosses.",
      ago(51, 10),
      ago(50, 50),
    ),
    result("t1", ago(50, 50)),

    message(
      "t2",
      ago(44),
      "Add a test for a rider who never crosses the line.",
    ),
    runStart("t2", ago(44)),
    ...read(
      "t2",
      7,
      "/home/user/race-timer/src/split-clock.test.ts",
      ago(43, 58),
      ago(43, 55),
    ),
    ...edit(
      "t2",
      8,
      "/home/user/race-timer/src/split-clock.test.ts",
      ago(43, 40),
      ago(43, 35),
    ),
    // The run waits 40s for the owner before it runs: the approval and its
    // answer come between the input of the call and its result.
    ...run("t2", 9, "bun test split-clock", ago(43, 30)),
    {
      turn: "t2",
      ago: ago(43, 29),
      event: {
        type: "approval",
        id: "approval-t2",
        step: 9,
        toolName: "Bash",
        toolUseId: "toolu_t2_9",
        input: { command: "bun test split-clock" },
        reason: null,
        question: "Run bun test split-clock?",
        effect: "Runs the tests of the split clock.",
        fields: [],
        body: null,
        calls: 1,
        state: "pending",
      },
    },
    {
      turn: "t2",
      ago: ago(42, 49),
      event: {
        type: "approval.update",
        id: "approval-t2",
        state: "approved",
        note: null,
      },
    },
    ...callEnd("t2", 9, ago(43, 30), ago(42, 40), "ok"),
    ...block(
      "t2",
      10,
      "text",
      "Added a test to `split-clock.test.ts`. It fails now.\n\nThe split never closes, so the test times out after 5s. That matches the bug.",
      ago(42, 38),
      ago(42, 20),
    ),
    result("t2", ago(42, 20)),

    message("t3", ago(23), "Why does the next rider wait?"),
    runStart("t3", ago(23)),
    ...search("t3", 11, "startSplit", ago(22, 58), ago(22, 55)),
    ...read(
      "t3",
      12,
      "/home/user/race-timer/src/start.ts",
      ago(22, 54),
      ago(22, 50),
    ),
    ...block(
      "t3",
      13,
      "text",
      "`startSplit` waits for `clockEnd` of the rider before.\n\n`clockEnd` stays null when no one crosses, so the wait never ends.",
      ago(22, 40),
      ago(22, 12),
    ),
    result("t3", ago(22, 12)),

    message(
      "t4",
      ago(1, 10),
      "The split timer sticks at 0:00 when the first rider's clock runs out. The next rider never starts. Find the cause and fix it.",
    ),
    runStart("t4", ago(1, 10)),
    ...read(
      "t4",
      14,
      "/home/user/race-timer/src/split-clock.ts",
      ago(1, 8),
      ago(1, 5),
    ),
    ...edit(
      "t4",
      15,
      "/home/user/race-timer/src/split-clock.ts",
      ago(0, 40),
      ago(0, 30),
    ),
    ...run("t4", 16, "bun test split-timer", ago(0, 8)),
  ],
  // The turn runs since its message. The fix is on the disk, not committed.
  gaps: (now) => ({
    stateSince: now - ago(1, 10),
    latestEvent: "Bash: bun test split-timer",
    pullRequests: [],
    uncommitted: { files: 2, added: 41, removed: 6 },
    toPush: null,
  }),
}
