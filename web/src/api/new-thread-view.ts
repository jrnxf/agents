// What the new thread page shows of the agents: the agents that the
// composer names, the chips that start a run with no text, and the
// repository of each agent.
import {
  type EffortFace,
  effortShown,
  modelShown,
} from "@/components/new-thread/pickers"
import { AUTO, openingEffort, openingModel } from "@/lib/thread-defaults"

import type {
  ApiAgent,
  ApiAgentEntry,
  ApiRun,
  ApiSchedule,
  Effort,
} from "@platform/http/api-types"

export type StartAgent = Extract<ApiAgent, { kind: "agent" }>

/** The manual trigger of an agent that can start by hand, or undefined. */
function manualOf(agent: ApiAgentEntry) {
  if (agent.kind !== "agent" || agent.missingEnv) return undefined
  return agent.triggers.find((trigger) => trigger.kind === "manual")
}

/** The agents that take a text, for the agent menu of the composer. */
export function textAgents(entries: readonly ApiAgentEntry[]): StartAgent[] {
  return entries.filter(
    (entry): entry is StartAgent => manualOf(entry)?.input != null,
  )
}

/**
 * The agent that the composer opens on: the one of the URL, else the
 * default of Settings, else the first that takes a text.
 */
export function openingAgent(
  agents: readonly StartAgent[],
  urlAgent: string | undefined,
  wantedAgent: string | undefined,
): StartAgent | undefined {
  return (
    agents.find((a) => a.id === urlAgent) ??
    agents.find((a) => a.id === wantedAgent) ??
    agents[0]
  )
}

/**
 * The agents that start with no text, for the chips under the composer: no
 * input, or an input that they do not require.
 */
export function chipAgents(entries: readonly ApiAgentEntry[]): StartAgent[] {
  return entries.filter((entry): entry is StartAgent => {
    const manual = manualOf(entry)
    return manual !== undefined && manual.input?.required !== true
  })
}

/**
 * The repository of a start of this agent. `pick`: the owner picks one at
 * each start (M4 6.15). `fixed`: the agent names one. `none`: the agent has
 * no workspace.
 */
export type RepositoryMode =
  | { kind: "pick" }
  | { kind: "fixed"; name: string }
  | { kind: "none" }

export function repositoryMode(agent: StartAgent): RepositoryMode {
  if (agent.workspace === null) return { kind: "none" }
  if (agent.workspace.repository === null) return { kind: "pick" }
  return { kind: "fixed", name: agent.workspace.repository }
}

/**
 * What the repository picker of the foot shows: a label for no repository
 * or a fixed one, else a menu with its pick or none.
 */
export type RepositoryFace =
  | { kind: "none" }
  | { kind: "fixed"; name: string }
  | { kind: "pick"; name: string | null }

/**
 * The faces of the foot of the composer at rest: what each picker shows.
 * The skeleton of the page draws them, so the swap moves nothing.
 */
export type FootFaces = {
  agent: string
  repository: RepositoryFace
  /** The text of the model picker. */
  model: string
  effort: EffortFace | null
}

/**
 * The faces of the foot that the composer opens on for this agent, with
 * the defaults of Settings and the repository that it opens on.
 */
export function footFaces(
  agent: StartAgent,
  wanted: { model: string | undefined; effort: Effort | undefined },
  repository: string | null,
): FootFaces {
  const mode = repositoryMode(agent)
  const model = openingModel(agent, wanted.model)
  return {
    agent: agent.id,
    repository:
      mode.kind === "pick" ? { kind: "pick", name: repository } : mode,
    model: modelShown(model, null),
    effort: effortShown(
      agent.efforts,
      openingEffort(agent, wanted.effort),
      model === AUTO,
      null,
    ),
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

function isRepositoryFace(value: unknown): value is RepositoryFace {
  if (!isRecord(value)) return false
  if (value.kind === "none") return true
  if (value.kind === "fixed") return typeof value.name === "string"
  if (value.kind === "pick") {
    return value.name === null || typeof value.name === "string"
  }
  return false
}

const isEffortFace = (value: unknown): value is EffortFace =>
  isRecord(value) &&
  typeof value.fixed === "boolean" &&
  typeof value.label === "string"

/**
 * The faces that the browser kept, or null when the value is not one: an
 * older shape, or an edit by hand. The skeleton then draws plain bars.
 */
export function readFootFaces(value: unknown): FootFaces | null {
  if (!isRecord(value)) return null
  const { agent, repository, model, effort } = value
  if (typeof agent !== "string" || agent === "") return null
  if (typeof model !== "string" || !isRepositoryFace(repository)) return null
  if (effort !== null && !isEffortFace(effort)) return null
  return {
    agent,
    repository,
    model,
    effort:
      effort === null ? null : { fixed: effort.fixed, label: effort.label },
  }
}

/** The next run of each scheduled agent, the soonest slot of its schedules. */
export function nextRuns(
  schedules: readonly ApiSchedule[],
): Map<string, number> {
  const next = new Map<string, number>()
  for (const s of schedules) {
    if (s.nextRun === null) continue
    const at = Date.parse(s.nextRun.at)
    const known = next.get(s.agentId)
    if (known === undefined || at < known) next.set(s.agentId, at)
  }
  return next
}

/**
 * The chips in their order: the agent that ran last first, then the agents
 * with no run, by id. The order holds while the page is open.
 */
export function chipOrder(
  agents: readonly StartAgent[],
  runs: readonly ApiRun[],
): StartAgent[] {
  const latest = new Map<string, number>()
  for (const run of runs) {
    const at = Date.parse(run.startedAt ?? run.createdAt)
    if (at > (latest.get(run.agentId) ?? -Infinity)) latest.set(run.agentId, at)
  }
  return agents.toSorted(
    (a, b) =>
      (latest.get(b.id) ?? -Infinity) - (latest.get(a.id) ?? -Infinity) ||
      a.id.localeCompare(b.id),
  )
}
