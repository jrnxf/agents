// owner.ask: a worker asks the owner one question, with up to four choices,
// and the run waits for the answer. The tool reuses the approval wait: the
// call always asks, so the card of the call is the question, and the run
// waits with no process until the owner answers. The answer is the note of
// the approval, so the model gets it as the result of the call, marked as
// the words of the owner. A question needs no new table or column: the
// choices are in the input of the call, which the approval row keeps.

import { z } from "zod"

import { defineTool, ToolError } from "../define"

/** The name of the tool. Only an interactive run offers it. */
export const ownerAskName = "owner.ask"
const NAME = ownerAskName

export const ownerAskLimits = {
  /** The most choices of one question. */
  choices: 4,
  /** The longest question, in characters. */
  questionChars: 1_000,
  /** The longest choice, in characters. */
  choiceChars: 120,
}

const input = z
  .object({
    question: z
      .string()
      .trim()
      .min(1)
      .max(ownerAskLimits.questionChars)
      .describe(
        "One question that only the owner can answer, such as a choice of product or design. Give the facts the owner needs to answer, in plain words.",
      ),
    choices: z
      .array(z.string().trim().min(1).max(ownerAskLimits.choiceChars))
      .max(ownerAskLimits.choices)
      // The card keys a button on its choice, and two same buttons tell the
      // owner nothing.
      .refine((choices) => new Set(choices).size === choices.length, {
        message:
          "Each choice must be different. Remove the repeated choice, or say how the choices differ.",
      })
      .optional()
      .describe(
        `Up to ${ownerAskLimits.choices} short answers that the owner can pick with one tap. Put your pick first. The owner can also write another answer.`,
      ),
  })
  .strict()

/** The text that the model gets for an answer of the owner. */
export function ownerAnswerText(note: string | null): string {
  if (note === null || note.trim() === "") {
    return "The owner closed the question with no answer. Pick a safe default, or stop and say why."
  }
  return [
    "The owner answered your question. The text between the markers is the owner's own words:",
    "<owner-answer>",
    note,
    "</owner-answer>",
  ].join("\n")
}

/** The text that the model gets when the owner skips the question. */
export function ownerSkipText(note: string | null): string {
  const text =
    "The owner did not answer the question. Pick a safe default, or stop and say why."
  return note === null ? text : `${text} Note from the owner: ${note}`
}

export const ownerAsk = defineTool({
  name: NAME,
  description:
    "Ask the owner one question when you cannot go on without a decision of the owner, and no safe default exists. The run waits until the owner answers, so ask only once you have done all the work that does not need the answer. Ask one question per call. The result is the answer of the owner.",
  // The call writes nothing. A rerun after a stop gives the same answer.
  effect: "read",
  // The card of the call is the question, so each call asks.
  alwaysAsk: true,
  input,
  approval: ({ question, choices = [] }) => ({
    question,
    effect: "The agent asks you a question. The run waits until you answer it.",
    fields: choices.map((choice, index) => ({
      label: `Choice ${index + 1}`,
      value: choice,
    })),
  }),
  handler: (_input, context) => {
    const approved = context.approvedCall
    // A call from the sandbox with no hook before it has no answer.
    if (approved === undefined) {
      throw new ToolError(
        `${NAME} has no answer of the owner for this call, so it gives nothing.`,
      )
    }
    return ownerAnswerText(approved.note ?? null)
  },
})
