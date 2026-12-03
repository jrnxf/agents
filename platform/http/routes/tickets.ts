// The ticket list routes (ticket loop spec 5.1, 8). The console uses them
// with the guards of every route: Host, Origin and Content-Type, in
// guards.ts. The bearer token of the external status app comes later.

import { z } from "zod"

import {
  answerTicketList,
  listTicketLists,
  type TicketList,
} from "../../db/tickets"
import type { Db } from "../../db/pool"
import type { NotificationChannel } from "../../notify/channel"
import type { TicketReader } from "../../tickets/github"
import { ticketAgentOf, type Registry } from "../../registry"
import { proposeTicketList, TicketReadError } from "../../tickets/propose"
import type {
  AnswerTicketListResponse,
  ApiTicketList,
  ProposeTicketListResponse,
  TicketListsResponse,
} from "../api-types"
import { HttpError, json, type Route } from "../router"
import { parseBody, readBody, uuidPattern } from "./runs"

const issueNumber = z.number().int().min(1)

const proposeBody = z.strictObject({
  repository: z.string(),
  specIssue: issueNumber,
  issues: z.array(issueNumber),
})

const answerBody = z.strictObject({
  answer: z.enum(["approve", "deny"]),
  version: z.number().int().min(1),
  note: z.string().max(2000).optional(),
})

const listStates = ["pending", "approved", "denied", "closed"] as const

export function toApiTicketList(list: TicketList): ApiTicketList {
  return {
    id: list.id,
    repository: list.repository,
    specIssue: list.specIssue,
    state: list.state,
    version: list.version,
    note: list.answerNote,
    answeredAt: list.answeredAt?.toISOString() ?? null,
    createdAt: list.createdAt.toISOString(),
    closedAt: list.closedAt?.toISOString() ?? null,
    tickets: list.items.map((item) => ({
      number: item.issueNumber,
      title: item.title,
      blockers: item.blockedBy.map((blocker) => ({
        repository: blocker.repository,
        number: blocker.number,
      })),
      cancelledAt: item.cancelledAt?.toISOString() ?? null,
      stoppedAt: item.stoppedAt?.toISOString() ?? null,
      stopReason: item.stopReason,
    })),
  }
}

export function ticketRoutes(deps: {
  db: Db
  registry: Registry
  /** The GitHub read. With none, the GitHub App is not set up. */
  ticketReader?: TicketReader
  channel?: NotificationChannel
  log?: (message: string) => void
}): Route[] {
  return [
    {
      method: "GET",
      path: "/api/ticket-lists",
      handler: async ({ url }) => {
        const state = url.searchParams.get("state")
        if (
          state !== null &&
          !(listStates as readonly string[]).includes(state)
        ) {
          throw new HttpError(
            400,
            "bad_request",
            `The state must be one of ${listStates.join(", ")}.`
          )
        }
        const lists = await listTicketLists(deps.db, {
          state: (state ?? undefined) as TicketList["state"] | undefined,
        })
        const body: TicketListsResponse = { lists: lists.map(toApiTicketList) }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/ticket-lists",
      handler: async ({ request }) => {
        const proposal = parseBody(proposeBody, await readBody(request))
        const reader = deps.ticketReader
        if (reader === undefined) {
          throw new HttpError(
            503,
            "unavailable",
            "The GitHub App is not set up, so the service cannot read the issues."
          )
        }
        let result
        try {
          result = await proposeTicketList({ ...deps, reader }, proposal)
        } catch (error) {
          if (error instanceof TicketReadError) {
            throw new HttpError(502, "unavailable", error.message)
          }
          throw error
        }
        if (!result.proposed) {
          throw new HttpError(400, "bad_request", result.reasons.join(" "))
        }
        const body: ProposeTicketListResponse = {
          list: toApiTicketList(result.list),
        }
        return json(body, { status: 201 })
      },
    },
    {
      method: "POST",
      path: "/api/ticket-lists/:id/answer",
      handler: async ({ params, request }) => {
        const id = params.id ?? ""
        if (!uuidPattern.test(id)) {
          throw new HttpError(
            404,
            "not_found",
            `No ticket list with id "${id}".`
          )
        }
        const answer = parseBody(answerBody, await readBody(request))
        if (answer.answer === "approve") {
          // The agent file can change between propose and answer. An approval
          // closes the open list, so a list that no agent can run must not.
          const [row] = await deps.db.query<{ repository: string }>(
            "SELECT repository FROM ticket_lists WHERE id = $1",
            [id]
          )
          if (row && !ticketAgentOf(deps.registry, row.repository)) {
            throw new HttpError(
              409,
              "conflict",
              `No agent has a tickets trigger that names ${row.repository} now, so the list cannot run.`
            )
          }
        }
        const result = await answerTicketList(deps.db, {
          listId: id,
          ...answer,
        })
        if (result.answered) {
          const body: AnswerTicketListResponse = {
            list: toApiTicketList(result.list),
          }
          return json(body)
        }
        switch (result.reason) {
          case "not_found":
            throw new HttpError(
              404,
              "not_found",
              `No ticket list with id "${id}".`
            )
          case "answered":
            throw new HttpError(
              409,
              "conflict",
              `The list is ${result.state} already, so it takes no answer.`
            )
          case "changed":
            throw new HttpError(
              409,
              "conflict",
              `The list is at version ${result.version}, not ${answer.version}. Read it again before you answer.`
            )
        }
      },
    },
  ]
}
