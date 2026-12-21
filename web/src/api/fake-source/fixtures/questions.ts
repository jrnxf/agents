// Three threads that wait on a question of the agent (thread screens spec
// 5.4, issue 11): one question with a single choice, after an earlier turn
// whose question has an answer; one question with many choices; and one
// call with three questions. Each question comes as the real Claude driver
// writes it: the step of its AskUserQuestion call, then the question.
import {
  ago,
  block,
  call,
  callEnd,
  message,
  read,
  result,
  run,
  runStart,
  MODEL,
  type Body,
  type FakeFixture,
  type Line,
} from "./lines"

export const QUESTION_SINGLE_ID = "5c1e8b3a-2d4f-4a6b-9c7e-0f1a2b3c4d5e"
export const QUESTION_MULTI_ID = "7d2f9c4b-3e5a-4b7c-8d9f-1a2b3c4d5e6f"
export const QUESTION_THREE_ID = "8e3a0d5c-4f6b-4c8d-9e0a-2b3c4d5e6f70"

type Item = {
  question: string
  header: string
  multiSelect?: boolean
  options: [string, string][]
}

/**
 * The AskUserQuestion call of step `step`, then its `question` event, as
 * the runner writes them: the call stays open while the card waits.
 */
function ask(
  turn: string,
  step: number,
  id: string,
  items: Item[],
  from: number,
): Line[] {
  const questions = items.map((item) => ({
    question: item.question,
    header: item.header,
    multiSelect: item.multiSelect ?? false,
    options: item.options.map(([label, description]) => ({
      label,
      description,
    })),
  }))
  const event: Body = {
    type: "question",
    id,
    step,
    toolUseId: `toolu_${turn}_${step}`,
    questions,
    state: "pending",
  }
  return [
    ...call(turn, step, "AskUserQuestion", { questions }, from),
    { turn, ago: from, event },
  ]
}

const migration: Item = {
  question: "How should I land the migration?",
  header: "Migration",
  options: [
    ["Run it now", "Restarts the database. Live runs pause for about 10s."],
    ["Wait for tonight", "Opens the PR now. I run the migration at 02:00."],
    ["Skip the migration", "Keeps the old column. The fix still works."],
  ],
}

const tests: Item = {
  question: "Which tests should I run before the PR?",
  header: "Tests",
  multiSelect: true,
  options: [
    ["Unit tests", "About 40s."],
    ["Browser tests", "About 4m."],
    ["Replay the tape", "The real run that failed."],
  ],
}

const branch: Item = {
  question: "Where should the fix land?",
  header: "Branch",
  options: [
    ["A new branch", "fix/claim-race, with a PR to main."],
    ["The open PR", "Adds a commit to #214."],
  ],
}

function at(turn: string, when: number, event: Body): Line {
  return { turn, ago: when, event }
}

const single: FakeFixture = {
  id: QUESTION_SINGLE_ID,
  start: {
    title: "The queue test fails one run in twenty",
    place: { repository: "example/queue", branch: "main" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "waiting",
  lines: [
    message("s1", ago(40), "Is the claim index already on staging?"),
    runStart("s1", ago(40)),
    ...ask(
      "s1",
      1,
      "question-s1",
      [
        {
          question: "Which database should I look at?",
          header: "Database",
          options: [
            ["Staging", "The copy that the preview deploys use."],
            ["Production", "Read only. I make no change."],
          ],
        },
      ],
      ago(39, 50),
    ),
    at("s1", ago(39, 30), {
      type: "question.update",
      id: "question-s1",
      state: "answered",
      answers: [{ labels: ["Staging"] }],
    }),
    ...callEnd("s1", 1, ago(39, 50), ago(39, 30)),
    ...block(
      "s1",
      2,
      "text",
      "No. Staging has no index on `jobs.claim_id` yet.",
      ago(39),
      ago(38, 50),
    ),
    result("s1", ago(38, 50)),
    message(
      "s2",
      ago(6),
      "The queue test fails one run in twenty. Find why and fix it.",
    ),
    runStart("s2", ago(6)),
    ...read("s2", 2, "src/queue/claim.ts", ago(5, 50), ago(5, 45)),
    ...run("s2", 3, "bun test queue --rerun-each 40", ago(5, 40), ago(5)),
    ...block(
      "s2",
      4,
      "text",
      "The test fails when two runs claim the same job. The fix adds a unique index on `jobs.claim_id`, so it changes a migration file and needs a database restart.",
      ago(4, 50),
      ago(4, 40),
    ),
    ...ask("s2", 5, "question-s2", [migration], ago(4, 40)),
  ],
}

const multi: FakeFixture = {
  id: QUESTION_MULTI_ID,
  start: {
    title: "Check the claim fix before the PR",
    place: { repository: "example/queue", branch: "fix/claim-race" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "waiting",
  lines: [
    message("m1", ago(3), "Check the claim fix, then open the PR."),
    runStart("m1", ago(3)),
    ...block(
      "m1",
      1,
      "text",
      "The fix is ready. I can run three kinds of checks first.",
      ago(2, 50),
      ago(2, 45),
    ),
    ...ask("m1", 2, "question-m1", [tests], ago(2, 45)),
  ],
}

const three: FakeFixture = {
  id: QUESTION_THREE_ID,
  start: {
    title: "Land the claim fix",
    place: { repository: "example/queue", branch: "main" },
    provider: "claude",
    model: MODEL,
    permissionMode: "default",
  },
  state: "waiting",
  lines: [
    message("t1", ago(2), "Land the claim fix."),
    runStart("t1", ago(2)),
    ...block(
      "t1",
      1,
      "text",
      "Before I open the PR, I need three answers.",
      ago(1, 50),
      ago(1, 45),
    ),
    ...ask("t1", 2, "question-t1", [migration, tests, branch], ago(1, 45)),
  ],
}

export const questions: FakeFixture[] = [single, multi, three]
