// The check blocks in the event log of a run (run profile spec 3.5).

import { and, eq } from "drizzle-orm"

import { run, type Db } from "./pool"
import { runEvents } from "./schema"

import type { CheckEvent } from "@jrnxf/agents/chat/protocol"

/**
 * The checks of the gate of pr.open that failed in a run. The log keeps
 * them, so a restart of the service does not reset the count.
 */
export async function countCheckRefusals(
  db: Db,
  runId: string,
): Promise<number> {
  const rows = await run(
    db.orm
      .select({ event: runEvents.event })
      .from(runEvents)
      .where(and(eq(runEvents.runId, runId), eq(runEvents.type, "check"))),
  )
  return rows.filter((row) => {
    const event = row.event as CheckEvent
    return event.source === "pr.open" && !event.passed
  }).length
}
