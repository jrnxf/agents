// The check of a start by hand. The HTTP route and the test platform both use
// it, so a test of an agent rejects the same starts as the console.

import type { Agent, ManualTrigger } from "../define"

// A manual input is one line or one paragraph of text. The limit keeps one
// request from storing a large body in the run record.
export const maxManualInputLength = 10_000

/** A start by hand that the agent does not take. The message says why. */
export class ManualStartError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ManualStartError"
  }
}

/**
 * The input of a start by hand, as the text that the run stores: trimmed, and
 * undefined when empty. Throws ManualStartError when the agent has no manual
 * trigger, or when the input does not fit that trigger.
 */
export function manualInput(
  agent: Agent,
  input: string | undefined,
): string | undefined {
  const trigger = agent.triggers.find(
    (item): item is ManualTrigger => item.kind === "manual",
  )
  if (trigger === undefined) {
    throw new ManualStartError(`The agent "${agent.id}" has no manual trigger.`)
  }
  const text = input?.trim() ?? ""
  if (text.length > maxManualInputLength) {
    throw new ManualStartError(
      `The input is longer than ${maxManualInputLength} characters.`,
    )
  }
  if (trigger.input === undefined) {
    if (text !== "") {
      throw new ManualStartError("This agent takes no input for a manual run.")
    }
    return undefined
  }
  if (text === "" && trigger.input.required) {
    throw new ManualStartError(
      `The input "${trigger.input.label}" is required.`,
    )
  }
  return text === "" ? undefined : text
}
