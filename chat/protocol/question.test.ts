import { describe, expect, test } from "bun:test"

import { commandSchema, refuseForState, type ThreadView } from "./commands"
import { replayQuestions, type QuestionView } from "./question"

import type { QuestionItem, StoredEventBody } from "./events"

const thread = "6f1c2b8e-3a4d-4e5f-8a9b-0c1d2e3f4a5b"
const id = "0b7e9f2a-1c3d-4e5f-9a8b-7c6d5e4f3a2b"

const library: QuestionItem = {
  question: "Which library should format the dates?",
  header: "Library",
  options: [
    { label: "date-fns", description: "Small, one function per import." },
    { label: "Temporal", description: "The new built-in API." },
  ],
  multiSelect: false,
}

const checks: QuestionItem = {
  question: "Which checks should run?",
  header: "Checks",
  options: [
    { label: "Lint", description: "oxlint." },
    { label: "Tests", description: "bun test." },
    { label: "Types", description: "tsc." },
  ],
  multiSelect: true,
}

function asked(qid: string): StoredEventBody {
  return {
    type: "question",
    id: qid,
    step: 3,
    toolUseId: `toolu_${qid}`,
    questions: [library, checks],
    state: "pending",
  }
}

// Bug: a reload shows an answered or skipped question as open again, so the
// owner answers it a second time, or cannot see what they answered.
test("a reload shows each question in the state it ended, with its answers", () => {
  // Version 1 accepted answers longer than the current command limit.
  const answers = [{ labels: ["Temporal"] }, { text: "a".repeat(3001) }]
  const log: StoredEventBody[] = [
    asked("q1"),
    asked("q2"),
    asked("q3"),
    asked("q4"),
    { type: "question.update", id: "q2", state: "answered", answers },
    { type: "question.update", id: "q3", state: "skipped", answers: null },
    { type: "question.update", id: "q4", state: "cancelled", answers: null },
    // A second update of a closed question changes nothing (rule 5).
    { type: "question.update", id: "q3", state: "cancelled", answers: null },
    // An update of a question that the log does not hold.
    { type: "question.update", id: "q9", state: "skipped", answers: null },
  ]
  const cards = replayQuestions(log)

  expect(
    cards.map((card) => [card.event.id, card.state, card.answers]),
  ).toEqual([
    ["q1", "pending", null],
    ["q2", "answered", answers],
    ["q3", "skipped", null],
    ["q4", "cancelled", null],
  ])
})

// Bug: a newer runner closes a question in a state that this reader does not
// know, and the card stays open forever, so the owner answers a question
// that no turn waits on.
test("a reload closes a question that a newer runner closed in a new state", () => {
  const log = [
    asked("q1"),
    asked("q2"),
    { type: "question.update", id: "q1", state: "dismissed", answers: null },
    // A later answer does not open the closed card again.
    { type: "question.update", id: "q1", state: "skipped", answers: null },
    { type: "question.update", id: "q2", state: "dismissed" },
  ]

  expect(
    replayQuestions(log).map((card) => [
      card.event.id,
      card.state,
      card.answers,
    ]),
  ).toEqual([
    ["q1", "closed", null],
    ["q2", "closed", null],
  ])
})

function answer(body: unknown) {
  return commandSchema.parse({
    id,
    thread,
    type: "question.answer",
    question: "q1",
    ...(body as object),
  })
}

function view(state: QuestionView["state"]): ThreadView {
  return {
    turn: "turn-1",
    approvals: new Map(),
    questions: new Map([["q1", { state, questions: [library, checks] }]]),
  }
}

describe("a question answer that the runner must refuse", () => {
  // Bug: an answer from the phone after the Mac answered reaches the agent
  // as a second answer, or an answer after the turn ended starts nothing
  // but says it was taken.
  test("an answer to a closed question", () => {
    const command = answer({ answer: "skip" })
    expect(refuseForState(view("closed"), command)).toMatchObject({
      state: "refused",
      reason: { code: "question_closed" },
    })
    expect(refuseForState(view("open"), command)).toBeNull()
  })

  test("an answer to a question that the thread does not hold", () => {
    const command = answer({ answer: "skip" })
    // A runner with no question support names no questions.
    const none: ThreadView = { turn: "turn-1", approvals: new Map() }
    for (const thread of [none, view("open")]) {
      const other = { ...command, question: "q7" }
      expect(refuseForState(thread, other)).toMatchObject({
        reason: { code: "question_unknown" },
      })
    }
  })

  // Bug: the agent gets a label that it never offered, two labels for a
  // single choice, or an answer that leaves a question out, and acts on a
  // choice the owner did not make.
  test.each([
    ["too few replies", [{ labels: ["Temporal"] }]],
    ["an unknown label", [{ labels: ["moment"] }, { labels: ["Lint"] }]],
    [
      "two labels for one choice",
      [{ labels: ["date-fns", "Temporal"] }, { labels: ["Lint"] }],
    ],
    ["a label twice", [{ labels: ["Temporal"] }, { labels: ["Lint", "Lint"] }]],
  ])("%s", (_name, answers) => {
    expect(
      refuseForState(view("open"), answer({ answer: { answers } })),
    ).toMatchObject({
      reason: { code: "answer_invalid" },
    })
  })

  test("labels, several for a multiple choice, a text of the owner or a skip pass", () => {
    for (const answers of [
      [{ text: "Luxon" }, { labels: ["Lint", "Types"] }],
      [{ skipped: true }, { labels: ["Tests"] }],
    ]) {
      expect(
        refuseForState(view("open"), answer({ answer: { answers } })),
      ).toBeNull()
    }
  })
})
