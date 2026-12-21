// The question of the agent to the owner (thread protocol question 7.6): the
// rules of an answer, and the state of each question as a reader of the log
// rebuilds it. Pure functions: no I/O, no clock.
import { questionEventSchema, questionUpdateEventSchema } from "./schema"

import type {
  QuestionEvent,
  QuestionItem,
  QuestionReply,
  QuestionState,
} from "./events"

/** What the runner knows of a question, to check an answer to it. */
export type QuestionView = {
  state: "open" | "closed"
  questions: readonly QuestionItem[]
}

/**
 * Why the replies do not fit the questions, as a sentence for the owner, or
 * null when they fit. Each question gets one reply, in order. A reply of
 * labels names labels of that question only, each one time, and only one
 * when the question has a single choice.
 */
export function checkReplies(
  questions: readonly QuestionItem[],
  replies: readonly QuestionReply[],
): string | null {
  if (replies.length !== questions.length) {
    return `The question has ${questions.length} parts, and the answer has ${replies.length}.`
  }
  for (const [index, reply] of replies.entries()) {
    const question = questions[index]
    if (question === undefined || !("labels" in reply)) continue
    const known = new Set(question.options.map((option) => option.label))
    const unknown = reply.labels.find((label) => !known.has(label))
    if (unknown !== undefined) {
      return `"${unknown}" is not an option of question ${index + 1}.`
    }
    if (new Set(reply.labels).size !== reply.labels.length) {
      return `The answer to question ${index + 1} names an option twice.`
    }
    if (!question.multiSelect && reply.labels.length > 1) {
      return `Question ${index + 1} takes one option.`
    }
  }
  return null
}

/** A question of the log, in the state that its updates give it. */
export type QuestionCard = {
  event: QuestionEvent
  state: QuestionState
  /** The replies of an answered question, and else null. */
  answers: QuestionReply[] | null
}

/**
 * Each question of a log, in the order of the log, in its last state. So a
 * reload shows the card as it ended: pending, answered with its replies,
 * skipped or cancelled. The first update of a question closes it, and a
 * later one changes nothing (an entry never changes, rule 5). An update of
 * a question that the log does not hold, and an event that fails its
 * schema, are skipped.
 */
export function replayQuestions(
  events: Iterable<{ type: string }>,
): QuestionCard[] {
  const cards = new Map<string, QuestionCard>()
  for (const event of events) {
    if (event.type === "question") {
      const parsed = questionEventSchema.safeParse(event)
      if (!parsed.success || cards.has(parsed.data.id)) continue
      cards.set(parsed.data.id, {
        event: parsed.data,
        state: "pending",
        answers: null,
      })
    } else if (event.type === "question.update") {
      const parsed = questionUpdateEventSchema.safeParse(event)
      if (!parsed.success) continue
      const card = cards.get(parsed.data.id)
      if (card === undefined || card.state !== "pending") continue
      card.state = parsed.data.state
      card.answers =
        parsed.data.state === "answered" ? parsed.data.answers : null
    }
  }
  return [...cards.values()]
}
