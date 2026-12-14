// The task of the finding trigger (findings spec 5.6). A report queues a
// job for each agent that the finding starts. The job checks the finding
// again, as the owner can mark it known in between and a deploy can change
// the agent, then submits an unattended run. The run and its row in
// finding_trigger_runs commit in one transaction, under the lock of the
// finding, so a retry or a second job starts no second run.
import { z } from "zod"

import {
  FINDING_TASK,
  lockFindingForRunIn,
  newestSightings,
  readFinding,
  recordFindingRunIn,
} from "../db/finding-triggers"
import {
  findingRunInput,
  findingStartsAgent,
  findingTriggerSightings,
} from "../findings/trigger"
import { RunRejectedError, type Executor } from "../runs/executor"

import type { Db } from "../db/pool"
import type { Registry } from "../registry"

export { FINDING_TASK }

const payloadSchema = z.object({ findingId: z.uuid(), agentId: z.string() })

export type FindingJobDeps = {
  db: Db
  registry: Pick<Registry, "getAgent">
  submit: Executor["submit"]
  log: (message: string) => void
}

export type FindingJobOutcome =
  /** A run started. */
  | "started"
  /**
   * No run: the finding is gone or not open, its count is below the trigger,
   * the agent lost its trigger, or the agent has a run of it already.
   */
  | "skipped"
  /** No run, and the journal says why. */
  | "refused"

/** The finding changed between the read and the lock. */
class FindingChanged extends Error {}

// A reason of the executor that can pass: the service stops, or GitHub did
// not answer. The queue tries the job again.
const passingRejections = new Set(["closed", "unavailable"])

/** The task of the job of one finding and one agent. */
export async function handleFindingJob(
  deps: FindingJobDeps,
  rawPayload: unknown,
): Promise<FindingJobOutcome> {
  const { findingId, agentId } = payloadSchema.parse(rawPayload)
  const agent = deps.registry.getAgent(agentId)
  if (agent === undefined) return "skipped"
  const finding = await readFinding(deps.db.orm, findingId)
  if (finding === null || !findingStartsAgent(agent, finding)) return "skipped"

  // An agent with no fixed repository works on the repository of the
  // finding, and a finding of no repository gives it none.
  let repository: string | undefined
  if (
    agent.workspace !== undefined &&
    agent.workspace.repository === undefined
  ) {
    if (finding.repository === null) {
      deps.log(
        `The finding ${finding.id} ("${finding.title}") starts no run of ${agentId}: it names no repository, and the agent has no fixed repository to work on.`,
      )
      return "refused"
    }
    repository = finding.repository
  }

  const sightings = await newestSightings(
    deps.db.orm,
    finding.id,
    findingTriggerSightings,
  )
  try {
    await deps.submit(
      {
        agentId,
        trigger: { kind: "finding", detail: { findingId: finding.id } },
        input: findingRunInput(finding, sightings),
        ...(repository === undefined ? {} : { repository }),
      },
      {
        before: async (client) => {
          // The owner can mark the finding known while the job waits.
          const locked = await lockFindingForRunIn(client, finding.id, agentId)
          if (locked === null || !findingStartsAgent(agent, locked)) {
            throw new FindingChanged()
          }
        },
        after: (client, created) =>
          recordFindingRunIn(client, {
            findingId: finding.id,
            agentId,
            runId: created.id,
          }),
      },
    )
  } catch (error) {
    if (error instanceof FindingChanged) return "skipped"
    if (
      error instanceof RunRejectedError &&
      !passingRejections.has(error.reason)
    ) {
      deps.log(
        `The finding ${finding.id} ("${finding.title}") starts no run of ${agentId}: ${error.message}`,
      )
      return "refused"
    }
    throw error
  }
  return "started"
}
