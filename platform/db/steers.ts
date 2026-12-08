// The queries of steers in the event log of a run (interactive session spec
// 5.3).

import { and, asc, eq, inArray, sql } from "drizzle-orm"

import { run, type Db } from "./pool"
import { runEvents } from "./schema"

import type { AttachmentRef, StoredEvent } from "@jrnxf/agents/chat/protocol"

/**
 * The steer when the log shows it held, with its `Attached:` lines and the
 * references of its files: a Send now cut the turn
 * that it started, during a tool call, and nobody sent it again since. Null
 * for any other steer. A stream that a defer or a restart started again
 * does not know the steers of an earlier stream, so the steerer reads them
 * here.
 */
export async function readHeldSteer(
  db: Db,
  runId: string,
  steerId: string,
): Promise<{ text: string; lines: string[]; refs: AttachmentRef[] } | null> {
  const rows = await run(
    db.orm
      .select({ event: runEvents.event })
      .from(runEvents)
      .where(
        and(
          eq(runEvents.runId, runId),
          inArray(runEvents.type, [
            "steer",
            "steer.read",
            "steer.remove",
            "steer.drop",
            "note",
            "steer.now",
          ]),
        ),
      )
      .orderBy(asc(runEvents.seq)),
  )
  let steer: { text: string; lines: string[]; refs: AttachmentRef[] } | null =
    null
  let held = false
  for (const { event } of rows as { event: StoredEvent }[]) {
    if (event.type === "steer" && event.id === steerId) {
      steer = {
        text: event.text,
        lines: event.lines ?? [],
        refs: event.attachments ?? [],
      }
    }
    // A held steer that the owner sent again is read at its turn, or the
    // owner took it back. One that a stream end left undelivered became a
    // note or a drop.
    if (
      (event.type === "steer.read" ||
        event.type === "steer.remove" ||
        event.type === "steer.drop" ||
        event.type === "note") &&
      event.id === steerId
    ) {
      held = false
    }
    if (event.type === "steer.now") {
      if (event.held.includes(steerId)) held = true
      if (event.resent.includes(steerId)) held = false
    }
  }
  return held ? steer : null
}

/**
 * The steers among `steerIds` that the model read once. A Send now that cut
 * their turn pushes them again, but the session holds their first message
 * with its images and the files are in the sandbox (spec 5.5). So a remove,
 * a drop or a note of such a steer keeps its attachments.
 */
export async function readSteerIds(
  db: Db,
  runId: string,
  steerIds: readonly string[],
): Promise<Set<string>> {
  if (steerIds.length === 0) return new Set()
  const id = sql<string>`${runEvents.event}->>'id'`
  const rows = await run(
    db.orm
      .selectDistinct({ id })
      .from(runEvents)
      .where(
        and(
          eq(runEvents.runId, runId),
          eq(runEvents.type, "steer.read"),
          inArray(id, [...steerIds]),
        ),
      ),
  )
  return new Set(rows.map((row) => row.id))
}
