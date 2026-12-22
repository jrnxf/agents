// The question of the agent to the owner (thread protocol question 7.6): the
// rules of an answer, and the state of each question as a reader of the log
// rebuilds it. Pure functions: no I/O, no clock.
import {
  questionEventSchema,
  questionReplySchema,
  questionUpdateEventSchema,
} from "./schema"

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
 * null when they fit. Each question gets one reply, in order, of one kind:
 * labels, a text or a skip. A reply of labels names labels of that question
 * only, each one time, and only one when the question has a single choice.
 * It checks the shape of each reply again, so a reply that a looser schema
 * let through gets a refusal, not a throw.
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
    if (question === undefined) continue
    const shape = questionReplySchema.safeParse(reply)
    if (!shape.success) {
      return `The answer to question ${index + 1} must hold labels, a text or a skip, and only one of them.`
    }
    // The shape holds, so the reply is one kind of `QuestionReply`.
    if (!("labels" in reply)) continue
    if (question.options.length === 0) {
      return `Question ${index + 1} takes only a text answer or a skip.`
    }
    const labels = reply.labels
    const known = new Set(question.options.map((option) => option.label))
    const unknown = labels.find((label) => !known.has(label))
    if (unknown !== undefined) {
      return `"${unknown}" is not an option of question ${index + 1}.`
    }
    if (new Set(labels).size !== labels.length) {
      return `The answer to question ${index + 1} names an option twice.`
    }
    if (!question.multiSelect && labels.length > 1) {
      return `Question ${index + 1} takes one option.`
    }
  }
  return null
}

/**
 * The state of a card: a state of the wire, or `closed` for an update in a
 * state that this reader does not know (from a newer runner). A closed card
 * takes no answer and shows no replies.
 */
export type QuestionCardState = QuestionState | "closed"

/** A question of the log, in the state that its updates give it. */
export type QuestionCard = {
  event: QuestionEvent
  state: QuestionCardState
  /** The replies of an answered question, and else null. */
  answers: QuestionReply[] | null
}

/**
 * Each question of a log, in the order of the log, in its last state. So a
 * reload shows the card as it ended: pending, answered with its replies,
 * skipped or cancelled. The first update of a question closes it, and a
 * later one changes nothing (an entry never changes, rule 5). An update
 * that names a known question but fails its schema, as a close state from a
 * newer runner, closes the card as `closed`, so it does not wait forever. An
 * update of a question that the log does not hold, and a question event
 * that fails its schema, are skipped. So pass every event of the log, not
 * only the ones that `checkEvent` finds valid: a reader that drops the
 * invalid ones first keeps a card of a newer close state pending.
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
      const id = "id" in event ? event.id : undefined
      const card = typeof id === "string" ? cards.get(id) : undefined
      if (card === undefined || card.state !== "pending") continue
      const parsed = questionUpdateEventSchema.safeParse(event)
      if (!parsed.success) {
        card.state = "closed"
        card.answers = null
        continue
      }
      card.state = parsed.data.state
      card.answers =
        parsed.data.state === "answered" ? parsed.data.answers : null
    }
  }
  return [...cards.values()]
}
