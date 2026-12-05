// The model and the effort of a run (interactive session spec 5.6). The
// start, the follow-up and the retry routes pick them, and the executor
// stores them on the run row, so every query of the run uses them.

import { resolveModel } from "../budget/prices"
import type { Agent } from "./agent"

/** The effort levels of `Options.effort` in the Agent SDK. */
export const efforts = ["low", "medium", "high", "xhigh", "max"] as const

export type Effort = (typeof efforts)[number]

export function isEffort(value: unknown): value is Effort {
  return efforts.includes(value as Effort)
}

/**
 * The models that a run of `agent` may use, the default first. For an agent
 * with a workspace: the model of the agent and `workspace.models`, as ids.
 * `defineAgent` checked that each has a price (`assertPricedModel`), so the
 * model proxy allows each one. An agent with no workspace has no proxy, and
 * its runs use its own model only, as it is written.
 */
export function runModels(agent: Agent): string[] {
  if (agent.workspace === undefined) return [agent.model]
  return [...new Set([resolveModel(agent.model), ...agent.workspace.models])]
}

export class RunModelError extends Error {
  /**
   * `not_allowed`: the request named a model that the agent does not allow.
   * `no_longer_allowed`: the run before used a model that the agent no
   * longer allows, and the request named none.
   */
  readonly reason: "not_allowed" | "no_longer_allowed"

  constructor(reason: RunModelError["reason"], message: string) {
    super(message)
    this.name = "RunModelError"
    this.reason = reason
  }
}

/**
 * The model of a new run. `requested` comes from the body of the route.
 * `previous` is the model of the run that a follow-up continues or that a
 * retry retries: the default when the body names none. With neither, the
 * run takes the model of the agent. Throws RunModelError for a model that
 * the agent does not allow.
 */
export function pickRunModel(
  agent: Agent,
  requested: string | undefined,
  previous: string | null = null
): string {
  const allowed = runModels(agent)
  const [fallback] = allowed
  if (fallback === undefined) throw new Error("An agent has a model.")
  const list = allowed.join(", ")
  if (requested !== undefined) {
    const model =
      agent.workspace === undefined ? requested : resolveModel(requested)
    if (!allowed.includes(model)) {
      throw new RunModelError(
        "not_allowed",
        `The agent "${agent.id}" does not allow the model ${JSON.stringify(requested.slice(0, 100))}. It allows: ${list}.`
      )
    }
    return model
  }
  if (previous === null) return fallback
  if (!allowed.includes(previous)) {
    throw new RunModelError(
      "no_longer_allowed",
      `The run before used the model ${previous}, which the agent "${agent.id}" no longer allows. Pick one of: ${list}.`
    )
  }
  return previous
}

/**
 * Throws when the agent does not allow the stored model of a run. A queued
 * or waiting run keeps its model while the definition of its agent can
 * change, so the start of each stream checks it again. A run from before
 * migration 0041 has no model and takes the model of the agent.
 */
export function assertRunModel(agent: Agent, model: string | null): string {
  const allowed = runModels(agent)
  if (model === null) return allowed[0] ?? agent.model
  if (!allowed.includes(model)) {
    throw new RunModelError(
      "no_longer_allowed",
      `The run uses the model ${model}, which the agent "${agent.id}" no longer allows. It allows: ${allowed.join(", ")}.`
    )
  }
  return model
}
