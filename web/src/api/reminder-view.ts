// What the Reminders section of the Schedule screen shows, from GET
// /api/reminders (reminders spec 4.9): the pending reminders with their
// wait, and the ones of the last 7 days that ended as missed or failed.

import { inWords } from "./home-view"
import { labelOf } from "./schedule-view"

import type { ApiReminder, ApiReminderSource } from "@platform/http/api-types"

export type PendingReminderRow = {
  id: string
  kind: ApiReminder["kind"]
  /** "in 2d 3h", or "Due now" for a reminder that fires at this moment. */
  countdown: string
  /** The fire time: "14:15", "Sat 07:00", "4 Jan 09:00". */
  when: string
  text: string
  /** The agent that a wake starts. Null for a push. */
  agentId: string | null
  /** "Push to your phone", or "Wake" for a run of the agent. */
  kindWords: string
  /** Run A, "owner" when a person set it, or "gone" when run A is gone. */
  from: ApiReminderSource
}

export type EndedReminderRow = {
  id: string
  status: "missed" | "failed"
  /** "Missed" or "Failed". */
  label: string
  when: string
  text: string
  agentId: string | null
  /** Why it did not fire, as the service stored it. */
  reason: string
  from: ApiReminderSource
}

/**
 * The rows of the Reminders section. The service sends the pending ones
 * soonest first, then the ended ones newest first, and the rows keep that
 * order. A reminder that fired or that the owner cancelled needs nothing, so
 * it shows nowhere.
 */
export function reminderRows(
  reminders: readonly ApiReminder[],
  nowMs: number,
): { pending: PendingReminderRow[]; ended: EndedReminderRow[] } {
  const pending: PendingReminderRow[] = []
  const ended: EndedReminderRow[] = []
  for (const reminder of reminders) {
    const fireAt = Date.parse(reminder.fireAt)
    const shared = {
      id: reminder.id,
      when: labelOf(reminder.fireAt, nowMs),
      text: reminder.text,
      agentId: reminder.agentId,
      from: reminder.from,
    }
    if (reminder.status === "pending") {
      pending.push({
        ...shared,
        kind: reminder.kind,
        // A wake that is due waits for the queue, or for the service to start
        // again. It is not "in under 1m".
        countdown: fireAt <= nowMs ? "Due now" : inWords(fireAt, nowMs),
        kindWords: reminder.kind === "push" ? "Push to your phone" : "Wake",
      })
    } else if (reminder.status === "missed" || reminder.status === "failed") {
      ended.push({
        ...shared,
        status: reminder.status,
        label: reminder.status === "missed" ? "Missed" : "Failed",
        reason: reminder.failure ?? "The service stored no reason.",
      })
    }
  }
  return { pending, ended }
}
