// The rules of the finding trigger (findings spec 5.6), with no I/O. The
// report reads them to queue a job for each agent, and the job reads them
// again before it submits the run, as a deploy can change the agent.

import { findingTriggerTakes, type FindingTrigger } from "../define/triggers"

import type { FindingRecord, SightingRecord } from "../db/findings"
import type { Json } from "../define"
import type { Agent } from "../define/agent"

/** The newest sightings that the input of a finding run holds (spec 5.10). */
export const findingTriggerSightings = 20

type FindingKey = Pick<FindingRecord, "kind" | "repository">

function findingTriggersOf(agent: Agent): FindingTrigger[] {
  return agent.triggers.filter(
    (trigger): trigger is FindingTrigger => trigger.kind === "finding",
  )
}

/**
 * The lowest `atCount` of the finding triggers of the agent that take this
 * finding, or null when none does. On an agent with a fixed repository a run
 * works on that repository only, so a trigger with no repositories takes a
 * finding of that repository or of none.
 */
export function findingTriggerCount(
  agent: Agent,
  finding: FindingKey,
): number | null {
  const fixed = agent.workspace?.repository
  if (
    fixed !== undefined &&
    finding.repository !== null &&
    finding.repository.toLowerCase() !== fixed.toLowerCase()
  ) {
    return null
  }
  const counts = findingTriggersOf(agent)
    .filter((trigger) => findingTriggerTakes(trigger, finding))
    .map((trigger) => trigger.atCount)
  return counts.length === 0 ? null : Math.min(...counts)
}

/**
 * True when a report of this finding starts a run of the agent: the finding
 * is `open` and its count reached the `atCount` of a trigger. A `known` or a
 * `fixed` finding starts nothing.
 */
export function findingStartsAgent(
  agent: Agent,
  finding: Pick<FindingRecord, "kind" | "repository" | "state" | "count">,
): boolean {
  if (finding.state !== "open") return false
  const atCount = findingTriggerCount(agent, finding)
  return atCount !== null && finding.count >= atCount
}

/** The ids of the agents that a report of this finding starts. */
export function findingTriggerAgents(
  agents: readonly Agent[],
  finding: Pick<FindingRecord, "kind" | "repository" | "state" | "count">,
): string[] {
  return agents
    .filter((agent) => findingStartsAgent(agent, finding))
    .map((agent) => agent.id)
}

/** The input of a finding run (spec 5.6). `sightings` is newest first. */
export function findingRunInput(
  finding: FindingRecord,
  sightings: readonly SightingRecord[],
): Json {
  return {
    finding: {
      id: finding.id,
      kind: finding.kind,
      repository: finding.repository,
      signature: finding.signature,
      title: finding.title,
      count: finding.count,
      firstSeenAt: finding.firstSeenAt.toISOString(),
      lastSeenAt: finding.lastSeenAt.toISOString(),
      sightings: sightings.slice(0, findingTriggerSightings).map((each) => ({
        runId: each.runId,
        agentId: each.agentId,
        seenAt: each.seenAt.toISOString(),
        pullRequest: each.pullRequest,
        commit: each.commit,
        url: each.url,
        detail: each.detail,
      })),
    },
  }
}
