// What the new thread page shows of the agents: the agents that the
// composer names, the chips that start a run with no text, and the
// repository of each agent.
import type {
  ApiAgent,
  ApiAgentEntry,
  ApiRun,
  ApiSchedule,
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
