// remind: an agent sets a reminder for later (reminders spec 4.7). A push
// sends a line to the phone of the owner. A wake starts a fresh run of this
// same agent, with an input and a note. The input has no field for another
// agent: the platform binds a wake to the agent of the run (spec 4.3).

import { z } from "zod"

import {
  defineTool,
  ToolError,
  type ToolContext,
  type ToolReminder,
} from "../define"
import { atHelp } from "../reminders/at"
import { reminderLimits } from "../reminders/check"

import type { Json } from "@jrnxf/agents/chat/protocol"

const NAME = "reminders.set"

const input = z
  .object({
    at: z
      .string()
      .describe(
        `When it fires. ${atHelp} A duration counts from when the call runs, which is after the owner approves it.`,
      ),
    kind: z
      .enum(["push", "wake"])
      .describe(
        "push: send the text to the phone of the owner. wake: start a fresh run of this agent at that time.",
      ),
    text: z
      .string()
      .describe(
        `The push text, or the reason of the wake. At most ${reminderLimits.textChars} characters.`,
      ),
    url: z
      .string()
      .optional()
      .describe("Push only: the page that opens on a tap."),
    input: z
      .json()
      .optional()
      .describe(
        "Wake only: the input of the new run, as the reminder() trigger of this agent takes it.",
      ),
    note: z
      .string()
      .optional()
      .describe(
        `Wake only: what the new run needs to know, at most ${reminderLimits.noteBytes} bytes. Write pointers, such as a pull request number, a check name or a file path. Do not paste tool output: the new run reads the current state itself.`,
      ),
    key: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "A key that keeps one reminder across a retry of this run, such as pr-271-review. A second call with the same key returns the first reminder.",
      ),
  })
  .strict()

type RemindInput = z.output<typeof input>

/** A call sets one reminder: a replay of the call finds it by this key. */
function dedupeKeyOf(call: RemindInput, context: ToolContext): string {
  return call.key === undefined
    ? `call:${context.toolCall.id}`
    : `key:${call.key}`
}

function remindersOf(context: ToolContext) {
  if (context.reminders === undefined) {
    throw new ToolError(`${NAME} is not available in this run.`)
  }
  return context.reminders
}

function result(reminder: ToolReminder) {
  return {
    id: reminder.id,
    kind: reminder.kind,
    fireAt: reminder.fireAt.toISOString(),
    status: reminder.status,
  }
}

export const remind = defineTool({
  name: NAME,
  description:
    "Set a reminder for later. A push sends a short text to the phone of the owner. A wake starts a fresh run of this agent at that time, with an input and a note, for a check that cannot happen now (a deploy, a review, a pull request that waits). The new run does not see this run: put what it needs in the note, as pointers, not copied output.",
  effect: "write",
  input,
  // A replay after a crash finds the reminder by its key.
  reconcile: async (context) => {
    const found = await remindersOf(context).find(
      dedupeKeyOf(context.input, context),
    )
    return found === null ? null : result(found)
  },
  handler: async (call, context) =>
    result(
      await remindersOf(context).set({
        kind: call.kind,
        at: call.at,
        text: call.text,
        ...(call.url === undefined ? {} : { url: call.url }),
        ...(call.input === undefined ? {} : { input: call.input as Json }),
        ...(call.note === undefined ? {} : { note: call.note }),
        dedupeKey: dedupeKeyOf(call, context),
      }),
    ),
})
