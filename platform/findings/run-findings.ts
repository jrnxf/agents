// The findings of one run, as its tools reach them (findings spec 5.7). The
// executor binds the run and its agent here, so a tool input cannot name
// another run or agent. A refusal of the check is a ToolError: the model
// reads its message and changes the call.

import {
  findReported,
  listFindings,
  reportFinding,
  updateFinding,
  type FindingRecord,
} from "../db/findings"
import {
  ToolError,
  type ToolFinding,
  type ToolFindingReport,
  type ToolFindings,
} from "../define"
import {
  checkFindingReport,
  checkFindingUpdate,
  FindingError,
  type CheckedFindingReport,
} from "./check"
import { findingTriggerAgents } from "./trigger"

import type { Db } from "../db/pool"
import type { Agent } from "../define/agent"

function toolErrorOf(error: unknown): unknown {
  return error instanceof FindingError ? new ToolError(error.message) : error
}

/** Runs a step and turns a refusal of the check into a ToolError. */
async function checked<T>(step: () => T | Promise<T>): Promise<T> {
  try {
    return await step()
  } catch (error) {
    throw toolErrorOf(error)
  }
}

function check(report: ToolFindingReport): Promise<CheckedFindingReport> {
  return checked(() => checkFindingReport(report))
}

function toTool(finding: FindingRecord): ToolFinding {
  return {
    id: finding.id,
    kind: finding.kind,
    repository: finding.repository,
    signature: finding.signature,
    title: finding.title,
    state: finding.state,
    count: finding.count,
    firstSeenAt: finding.firstSeenAt,
    lastSeenAt: finding.lastSeenAt,
    stateNote: finding.stateNote,
    link: finding.link,
  }
}

export function createRunFindings(
  db: Db,
  options: {
    runId: string
    agentId: string
    /** The agents of the service, for the finding trigger (spec 5.6). */
    agents?: () => readonly Agent[]
  },
): ToolFindings {
  const { runId, agentId, agents } = options
  return {
    async report(report) {
      const key = await check(report)
      const reported = await checked(() =>
        reportFinding(db, {
          runId,
          agentId,
          report: key,
          startsAgents: (finding) =>
            findingTriggerAgents(agents?.() ?? [], finding),
        }),
      )
      return {
        finding: toTool(reported.finding),
        outcome: reported.sighting.outcome,
      }
    },
    async reported(report) {
      const key = await check(report)
      const found = await findReported(db, { runId, key })
      return found === null
        ? null
        : { finding: toTool(found.finding), outcome: found.sighting.outcome }
    },
    async list(filter) {
      const listed = await listFindings(db, {
        states: filter.states,
        limit: filter.limit,
        ...(filter.kind === undefined ? {} : { kind: filter.kind }),
        ...(filter.repository === undefined
          ? {}
          : { repository: filter.repository }),
      })
      return listed.map(({ finding, sightings }) => ({
        finding: toTool(finding),
        sightings: sightings.map((sighting) => ({
          runId: sighting.runId,
          agentId: sighting.agentId,
          seenAt: sighting.seenAt,
          outcome: sighting.outcome,
          pullRequest: sighting.pullRequest,
          commit: sighting.commit,
          url: sighting.url,
          detail: sighting.detail,
        })),
      }))
    },
    async update(id, update) {
      const change = await checked(() => checkFindingUpdate(update))
      const updated = await updateFinding(db, id, change)
      if (updated === null) {
        throw new ToolError(
          `No finding has the id ${JSON.stringify(id)}. Call findings.list to get the id.`,
        )
      }
      return toTool(updated)
    },
  }
}
