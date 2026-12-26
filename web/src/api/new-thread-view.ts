// What the new thread page shows of the agents: the agents that the
// composer names, the chips that start a run with no text, and the
// repository of each agent.
import { Cron } from "croner"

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
 * What the composer opened on, kept with its faces: the agent of the URL,
 * and the agent, model and effort that Settings or "Last used" named.
 * Faces kept under other values are stale.
 */
export type FootKey = {
  url: string | null
  agent: string | null
  model: string | null
  effort: string | null
}

export function footKey(
  url: string | undefined,
  wanted: {
    agent: string | undefined
    model: string | undefined
    effort: Effort | undefined
  },
): FootKey {
  return {
    url: url ?? null,
    agent: wanted.agent ?? null,
    model: wanted.model ?? null,
    effort: wanted.effort ?? null,
  }
}

const KEY_FIELDS = ["url", "agent", "model", "effort"] as const

/**
 * The faces that the browser kept, when they still hold. Null for a value
 * that is not one (an older shape, an edit by hand), for faces kept under
 * another key (a start changed "Last used", Settings changed, or the URL
 * names another agent), and for an agent that the cached agents lack. The
 * skeleton then draws plain bars.
 */
export function keptFootFaces(
  value: unknown,
  key: FootKey,
  agentIds: readonly string[] | undefined,
): FootFaces | null {
  if (!isRecord(value) || !isRecord(value.key)) return null
  const kept = value.key
  if (KEY_FIELDS.some((field) => kept[field] !== key[field])) return null
  const faces = readFootFaces(value.faces)
  if (faces === null) return null
  if (agentIds !== undefined && !agentIds.includes(faces.agent)) return null
  return faces
}

function readFootFaces(value: unknown): FootFaces | null {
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

/**
 * The next run of a scheduled agent: the soonest slot of its schedules, and
 * the schedules that make a run, so a page can find the slot after it once
 * it is past.
 */
export type NextRun = {
  at: number
  schedules: { cron: string; timeZone: string }[]
}

/** The next run of each scheduled agent, the soonest slot of its schedules. */
export function nextRuns(
  schedules: readonly ApiSchedule[],
): Map<string, NextRun> {
  const next = new Map<string, NextRun>()
  for (const s of schedules) {
    if (s.nextRun === null) continue
    const at = Date.parse(s.nextRun.at)
    const schedule = { cron: s.cron, timeZone: s.timeZone }
    const known = next.get(s.agentId)
    if (known === undefined) {
      next.set(s.agentId, { at, schedules: [schedule] })
      continue
    }
    known.schedules.push(schedule)
    if (at < known.at) known.at = at
  }
  return next
}

/**
 * The time of a next run that is not past at `nowMs`. A slot that is past,
 * as in a row saved yesterday or a schedule read before its slot fired,
 * gives the soonest slot of the schedules after `nowMs`, from the cron line
 * in its time zone, as the service finds it (platform/triggers/slots.ts).
 * Null when no schedule has a slot after `nowMs`, or a line does not parse.
 */
export function upcomingAt(next: NextRun, nowMs: number): number | null {
  if (next.at >= nowMs) return next.at
  let soonest: number | null = null
  for (const { cron, timeZone } of next.schedules) {
    try {
      const at = new Cron(cron, { timezone: timeZone })
        .nextRun(new Date(nowMs))
        ?.getTime()
      if (at !== undefined && (soonest === null || at < soonest)) soonest = at
    } catch {
      // A line that croner cannot read gives no time.
    }
  }
  return soonest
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
