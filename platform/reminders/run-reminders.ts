// The reminders of one run, as the remind tool gets them (reminders spec 4.3
// and 4.6). The service binds them to run A and its agent: a wake can start
// only that agent, and the chain depth comes from the reminder that started
// run A. A refusal is a ToolError, so the model reads what to change.

import {
  findReminderByKey,
  getReminder,
  setReminder,
  type ReminderRecord,
} from "../db/reminders"
import { getRun, type RunRecord } from "../db/runs"
import {
  ToolError,
  type Agent,
  type ToolReminder,
  type ToolReminders,
} from "../define"
import { parseAt } from "./at"
import {
  checkReminder,
  ReminderError,
  reminderIdOf,
  reminderLimits,
} from "./check"

import type { Db } from "../db/pool"

// A retry or a follow-up of a retry of …: a chain longer than this is a
// fault, not a real lineage, and the walk stops there.
const MAX_LINEAGE = 100

/**
 * Run A and the runs it retries or follows up, newest first. A retry or a
 * follow-up of run B is still run B for the chain depth and for a key.
 */
async function lineageOf(db: Db, runId: string): Promise<RunRecord[]> {
  const lineage: RunRecord[] = []
  let next: string | null = runId
  while (next !== null && lineage.length < MAX_LINEAGE) {
    const found: RunRecord | null = await getRun(db, next)
    if (found === null) break
    lineage.push(found)
    next = found.retryOf ?? found.continues
  }
  return lineage
}

/**
 * The chain depth of a lineage: the depth of the reminder that started its
 * first run, or 0 when no reminder started it (spec 4.6).
 */
async function chainDepthOf(
  db: Db,
  lineage: readonly RunRecord[],
): Promise<number> {
  for (const run of lineage) {
    const reminderId = reminderIdOf(run.trigger)
    if (reminderId !== undefined) {
      return (await getReminder(db, reminderId))?.chainDepth ?? 0
    }
  }
  return 0
}

function toTool(reminder: ReminderRecord): ToolReminder {
  return {
    id: reminder.id,
    kind: reminder.kind,
    fireAt: reminder.fireAt,
    status: reminder.status,
  }
}

export function createRunReminders(
  db: Db,
  options: {
    /** The agent of run A. A wake starts only this agent. */
    agent: Agent
    runId: string
    /** False when push is not set up, so a push is refused (spec 4.4). */
    pushOn: boolean
    /** The clock. A test sets it. */
    now?: () => Date
  },
): ToolReminders {
  const { agent, runId } = options
  const runIdsOf = async () => (await lineageOf(db, runId)).map((run) => run.id)
  return {
    async find(dedupeKey) {
      const found = await findReminderByKey(db, await runIdsOf(), dedupeKey)
      return found === null ? null : toTool(found)
    },
    async set(request) {
      const lineage = await lineageOf(db, runId)
      // A replay of a call returns its first row, before any check that the
      // time since may fail. Its status tells the model if it still waits.
      const replay = await findReminderByKey(
        db,
        lineage.map((run) => run.id),
        request.dedupeKey,
      )
      if (replay !== null) return toTool(replay)
      if (request.kind === "push" && !options.pushOn) {
        throw new ToolError(
          "Push is not set up on this service, so a push reminder cannot be sent. Set a wake, or tell the owner.",
        )
      }
      const depth = (await chainDepthOf(db, lineage)) + 1
      if (request.kind === "wake" && depth > reminderLimits.chainDepth) {
        throw new ToolError(
          `This run was started by a chain of ${depth - 1} wakes, the cap. It cannot set another wake. Finish the work in this run, or set a push to ask the owner.`,
        )
      }
      // One clock read for the parse and the check, so "1m" passes.
      const now = (options.now ?? (() => new Date()))()
      let fireAt: Date
      try {
        fireAt = parseAt(request.at, now)
      } catch (error) {
        throw new ToolError(
          error instanceof Error ? error.message : String(error),
        )
      }
      try {
        const checked = checkReminder(
          {
            kind: request.kind,
            fireAt,
            text: request.text,
            ...(request.url === undefined ? {} : { url: request.url }),
            ...(request.input === undefined ? {} : { input: request.input }),
            ...(request.note === undefined ? {} : { note: request.note }),
            ...(request.kind === "wake" ? { agentId: agent.id } : {}),
          },
          { now, getAgent: (id) => (id === agent.id ? agent : undefined) },
        )
        const { reminder } = await setReminder(db, {
          ...checked,
          createdByRunId: runId,
          chainDepth: depth,
          dedupeKey: request.dedupeKey,
        })
        return toTool(reminder)
      } catch (error) {
        if (error instanceof ReminderError) throw new ToolError(error.message)
        throw error
      }
    },
  }
}
