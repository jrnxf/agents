// The reminders API (reminders spec 4.8): the owner, the CLI and a Claude
// session set, list, move and cancel reminders from outside a run. Each route
// takes the runs token, so `agents reminders` works from a machine that the
// service does not trust. A refused set answers 400 with the reason.

import { z } from "zod"

import {
  cancelReminder,
  listReminders,
  moveReminder,
  setReminder,
  type ReminderChangeError,
  type ReminderRecord,
} from "../../db/reminders"
import { parseAt } from "../../reminders/at"
import {
  checkFireAt,
  checkReminder,
  ReminderError,
} from "../../reminders/check"
import { HttpError, json, type Route } from "../router"
import { parseBody, readBody, uuidPattern } from "./runs"

import type { Db } from "../../db/pool"
import type { Json } from "../../define"
import type { NotificationChannel } from "../../notify/channel"
import type { Registry } from "../../registry"
import type {
  ApiReminder,
  ReminderResponse,
  RemindersResponse,
} from "../api-types"

const DAY = 24 * 60 * 60_000

// The input of the remind tool, plus the agent of a wake. A key is for the
// replay of a tool call, so the API takes none.
const setBody = z
  .object({
    at: z.string().min(1),
    kind: z.enum(["push", "wake"]),
    text: z.string(),
    url: z.string().optional(),
    agentId: z.string().optional(),
    input: z.json().optional(),
    note: z.string().optional(),
  })
  .strict()

const moveBody = z.object({ at: z.string().min(1) }).strict()

export function toApiReminder(reminder: ReminderRecord): ApiReminder {
  return {
    id: reminder.id,
    kind: reminder.kind,
    fireAt: reminder.fireAt.toISOString(),
    text: reminder.text,
    url: reminder.url,
    agentId: reminder.agentId,
    input: reminder.input,
    note: reminder.note,
    createdByRunId: reminder.createdByRunId,
    status: reminder.status,
    failure: reminder.failure,
    firedRunId: reminder.firedRunId,
    createdAt: reminder.createdAt.toISOString(),
    firedAt: reminder.firedAt?.toISOString() ?? null,
  }
}

function refused(error: unknown): unknown {
  return error instanceof ReminderError
    ? new HttpError(400, "bad_request", error.message)
    : error
}

/** The time that `at` names, or a 400 that says how to write it. */
function fireAtOf(at: string, now: Date): Date {
  try {
    return parseAt(at, now)
  } catch (error) {
    throw new HttpError(
      400,
      "bad_request",
      error instanceof Error ? error.message : String(error),
    )
  }
}

function notFound(id: string): HttpError {
  return new HttpError(404, "not_found", `No reminder has the id ${id}.`)
}

/** The id of the path. An id that is not a UUID names no reminder. */
function idOf(params: Record<string, string>): string {
  const id = params.id ?? ""
  if (!uuidPattern.test(id)) throw notFound(id)
  return id
}

/** The answer of a move or a cancel. */
function changed(
  result: ReminderRecord | ReminderChangeError,
  id: string,
): Response {
  if (result === "not_found") throw notFound(id)
  if (result === "not_pending") {
    throw new HttpError(
      409,
      "conflict",
      `The reminder ${id} is not pending, so it cannot change.`,
    )
  }
  const body: ReminderResponse = { reminder: toApiReminder(result) }
  return json(body)
}

export function reminderRoutes(deps: {
  db: Db
  registry: Pick<Registry, "getAgent">
  /** The push channel. Undefined when push is off, so a push is refused. */
  channel?: NotificationChannel
  now?: () => Date
}): Route[] {
  const now = deps.now ?? (() => new Date())
  return [
    {
      method: "GET",
      path: "/api/reminders",
      acceptsRunsToken: true,
      handler: async () => {
        const at = now()
        const body: RemindersResponse = {
          now: at.toISOString(),
          reminders: (
            await listReminders(deps.db, new Date(at.getTime() - 7 * DAY))
          ).map(toApiReminder),
        }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/reminders",
      acceptsRunsToken: true,
      handler: async ({ request }) => {
        const asked = parseBody(setBody, await readBody(request))
        if (asked.kind === "push" && deps.channel === undefined) {
          throw new HttpError(
            400,
            "bad_request",
            "Push is not set up on this service, so a push reminder cannot be sent.",
          )
        }
        // One clock read for the parse and the check, so "1m" passes.
        const at = now()
        try {
          const checked = checkReminder(
            {
              kind: asked.kind,
              fireAt: fireAtOf(asked.at, at),
              text: asked.text,
              ...(asked.url === undefined ? {} : { url: asked.url }),
              ...(asked.agentId === undefined
                ? {}
                : { agentId: asked.agentId }),
              ...(asked.input === undefined
                ? {}
                : { input: asked.input as Json }),
              ...(asked.note === undefined ? {} : { note: asked.note }),
            },
            { now: at, getAgent: (id) => deps.registry.getAgent(id) },
          )
          const { reminder } = await setReminder(deps.db, {
            ...checked,
            createdByRunId: null,
            chainDepth: 0,
            dedupeKey: null,
          })
          const body: ReminderResponse = { reminder: toApiReminder(reminder) }
          return json(body, { status: 201 })
        } catch (error) {
          throw refused(error)
        }
      },
    },
    {
      method: "PATCH",
      path: "/api/reminders/:id",
      acceptsRunsToken: true,
      handler: async ({ request, params }) => {
        const id = idOf(params)
        const { at: text } = parseBody(moveBody, await readBody(request))
        const at = now()
        const fireAt = fireAtOf(text, at)
        try {
          checkFireAt(fireAt, at)
        } catch (error) {
          throw refused(error)
        }
        return changed(await moveReminder(deps.db, id, fireAt), id)
      },
    },
    {
      method: "DELETE",
      path: "/api/reminders/:id",
      acceptsRunsToken: true,
      handler: async ({ params }) => {
        const id = idOf(params)
        return changed(await cancelReminder(deps.db, id), id)
      },
    },
  ]
}
