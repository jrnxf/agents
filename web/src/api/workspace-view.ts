// What the Workspace shows (desktop shell spec 5.12 and 5.13): the quota of
// the Workspace row, the groups of the Agents screen and the rows of the
// Repositories screen.
import {
  repositoryLabel,
  shortAge,
  type ThreadGroup,
} from "@jrnxf/agents/chat/client"

import { resetLabel, sevenDayWindow } from "@/api/usage-view"

import type { ApiAgentEntry, UsageResponse } from "@platform/http/api-types"

import type { AgentTile, HomeAgentRow } from "@/api/home-view"

export type Quota = {
  /** A whole percent of the 7-day window of the plan. It can pass 100. */
  percent: number
  /** "41% of week". */
  label: string
  /** "Weekly quota: 41% used. It resets Thu 09:00." */
  title: string
}

/**
 * The quota of the Workspace row, from the 7-day window of the plan. Null
 * with no usage (no hub) or no current sample, so the bar never shows a
 * false 0%.
 */
export function quotaOf(usage: UsageResponse | undefined): Quota | null {
  if (usage === undefined) return null
  const window = sevenDayWindow(usage)
  if (window === null || window.utilization === null) return null
  const percent = Math.round(window.utilization * 100)
  const resets =
    window.resetsAt === null ? "" : ` It resets ${resetLabel(window.resetsAt)}.`
  return {
    percent,
    label: `${percent}% of week`,
    title: `Weekly quota: ${percent}% used.${resets}`,
  }
}

export type AgentGroupKey = "running" | "idle" | "setup"

export type AgentLine = {
  id: string
  description: string
  setup: boolean
  /** "Daily 07:30", "Webhook", "Manual start". Empty for a placeholder. */
  trigger: string
  /** The words at the right: the live run, the next slot, or the state. */
  status: string
  tone: "live" | "attn" | "fail" | "muted"
  /** An agent with only a manual trigger: the row offers "Start". */
  manual: boolean
}

export type AgentGroup = {
  key: AgentGroupKey
  label: string
  lines: AgentLine[]
}

const groupLabels: Record<AgentGroupKey, string> = {
  running: "Running",
  idle: "Idle",
  setup: "Not set up yet",
}

/** The tile states that say no more than the trigger column. */
const triggerStates = new Set(["Manual start", "Next delivery"])

/**
 * The agents of the Agents screen in the groups Running, Idle and Not set up
 * yet. An agent with a live run (running, waiting or queued) is Running. An
 * empty group does not show. An idle agent with no next slot shows the age
 * of its last run, as "Last run 1d", in place of a state that repeats its
 * trigger.
 */
export function agentGroups(
  entries: readonly ApiAgentEntry[],
  rows: ReadonlyMap<
    string,
    { row: HomeAgentRow; tile: AgentTile; lastRunAt: number | null }
  >,
  nowMs: number,
): AgentGroup[] {
  const lines: Record<AgentGroupKey, AgentLine[]> = {
    running: [],
    idle: [],
    setup: [],
  }
  for (const entry of entries) {
    const found = rows.get(entry.id)
    if (entry.kind === "placeholder" || found === undefined) {
      lines.setup.push({
        id: entry.id,
        description: entry.description,
        setup: false,
        trigger: "",
        status: "Not set up yet",
        tone: "muted",
        manual: false,
      })
      continue
    }
    const { row, tile, lastRunAt } = found
    const live = row.live
    const tone: AgentLine["tone"] = row.broken
      ? "fail"
      : live?.state === "running"
        ? "live"
        : live?.state === "waiting"
          ? "attn"
          : "muted"
    const status =
      live !== undefined
        ? `${tile.state} · #${live.number}`
        : !triggerStates.has(tile.state)
          ? tile.state
          : lastRunAt === null
            ? "No runs yet"
            : `Last run ${shortAge(nowMs - lastRunAt)}`
    lines[live === undefined ? "idle" : "running"].push({
      id: entry.id,
      description: entry.description,
      setup: true,
      trigger: row.trigger.label,
      status,
      tone,
      manual: entry.triggers.some((trigger) => trigger.kind === "manual"),
    })
  }
  return (["running", "idle", "setup"] as const)
    .filter((key) => lines[key].length > 0)
    .map((key) => ({ key, label: groupLabels[key], lines: lines[key] }))
}

/** The number of agents with a run that works now, for the meta of Agents. */
export function runningCount(groups: readonly AgentGroup[]): number {
  return groups.find((group) => group.key === "running")?.lines.length ?? 0
}

export type RepositoryRow = {
  /** The key of the group of the full list: the repository, else the folder. */
  key: string
  /** The repository, else the last part of the folder path. */
  label: string
  /** `owner/name`, for the run profile page. Null for a bare folder. */
  repository: string | null
  /** The open threads of the summaries. */
  open: number
}

/**
 * The rows of the Repositories screen: one for each folder in the places of
 * the summaries, plus each repository of the host list that no thread names
 * yet. The groups keep the order of the list, and the host list follows by
 * name.
 */
export function repositoryRows(
  groups: readonly ThreadGroup[],
  hostRepositories: readonly string[],
): RepositoryRow[] {
  const rows: RepositoryRow[] = groups.map((group) => {
    const repository = group.place.repository?.trim() ?? ""
    return {
      key: group.key,
      label: repositoryLabel(group.place) ?? "No folder",
      repository: repository.includes("/") ? repository : null,
      open: group.count,
    }
  })
  const seen = new Set(rows.map((row) => row.key))
  const extra = [...new Set(hostRepositories)]
    .filter((repository) => !seen.has(repository))
    .toSorted((a, b) => a.localeCompare(b))
    .map((repository) => ({
      key: repository,
      label: repository,
      repository,
      open: 0,
    }))
  return [...rows, ...extra]
}
