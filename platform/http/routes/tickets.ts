// The ticket loop routes (ticket loop spec 5.1, 5.3, 5.4, 8): the lists, the
// owner's retry or release of a claim, and the blocker cards. The console uses
// them with the guards of every route: Host, Origin and Content-Type, in
// guards.ts. The four routes of section 8, marked `acceptsTicketToken`, also
// take the bearer token of the external status app.

import { z } from "zod"

import {
  answerTicketCard,
  answerTicketList,
  listTicketCards,
  listTicketClaims,
  listTicketLists,
  listTicketRuns,
  releasedBlockers,
  ticketListRepository,
  type TicketCard,
  type TicketClaim,
  type TicketList,
  type TicketKey,
  type TicketRun,
} from "../../db/tickets"
import { ticketAgentOf, type Registry } from "../../registry"
import { ticketBranch } from "../../tickets/claim-moves"
import { cardAnswerNotice, listAnswerNotice } from "../../tickets/notices"
import { proposeTicketList, TicketReadError } from "../../tickets/propose"
import {
  releaseTicket,
  retryTicket,
  RetryReadError,
  type ClaimAnswerOutcome,
} from "../../tickets/retry"
import { HttpError, json, type Route } from "../router"
import { parseBody, readBody, uuidPattern } from "./runs"

import type { Db } from "../../db/pool"
import type { Notification, NotificationChannel } from "../../notify/channel"
import type { Executor } from "../../runs/executor"
import type { TicketReader } from "../../tickets/github"
import type {
  AnswerTicketCardResponse,
  AnswerTicketListResponse,
  ApiTicketCard,
  ApiTicketClaim,
  ApiTicketList,
  ProposeTicketListResponse,
  TicketCardsResponse,
  TicketClaimResponse,
  TicketListsResponse,
} from "../api-types"

const issueNumber = z.number().int().min(1)

const proposeBody = z.strictObject({
  repository: z.string(),
  specIssue: issueNumber,
  issues: z.array(issueNumber),
})

const answerBody = z
  .strictObject({
    answer: z.enum(["approve", "deny"]),
    version: z.number().int().min(1),
    note: z.string().max(2000).optional(),
    issues: z.array(issueNumber).max(500).optional(),
  })
  .refine((body) => body.answer === "approve" || !body.issues, {
    message: "only an approval names its tickets",
    path: ["issues"],
  })

const claimBody = z.strictObject({
  repository: z.string().min(1).max(200),
  issue: issueNumber,
  attempt: z.number().int().min(1),
})

const cardAnswerBody = z.strictObject({
  answer: z.enum(["release", "cancel"]),
  version: z.number().int().min(1),
  note: z.string().max(2000).optional(),
})

const listStates = ["pending", "approved", "denied", "closed"] as const
const cardStates = ["pending", "answered", "closed"] as const

// The longest summary of a ticket, in characters.
const summaryLength = 280

/**
 * The first paragraph of a pinned body, for the open row of the card: the
 * first block of text that is not a heading, a comment or a rule. A long one
 * ends at a word with an ellipsis.
 */
export function ticketSummary(body: string): string {
  const paragraph =
    body
      .replace(/<!--[\s\S]*?-->/g, "")
      .split(/\n\s*\n/)
      .map((block) =>
        block
          .split("\n")
          .filter((line) => !/^\s*(#{1,6}\s|[-*_]{3,}\s*$)/.test(line))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .find((block) => block !== "") ?? ""
  if (paragraph.length <= summaryLength) return paragraph
  const cut = paragraph.slice(0, summaryLength - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > summaryLength / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, "")}…`
}

// A ticket key for the runs. GitHub names a repository without case.
const runKey = (repository: string, issueNumber: number) =>
  `${repository.toLowerCase()}#${issueNumber}`

/** The runs of each ticket, keyed by `runKey`. */
async function runsByTicket(
  db: Db,
  tickets: readonly TicketKey[],
): Promise<Map<string, TicketRun[]>> {
  const byKey = new Map<string, TicketRun[]>()
  for (const run of await listTicketRuns(db, tickets)) {
    const key = runKey(run.repository, run.issueNumber)
    byKey.set(key, [...(byKey.get(key) ?? []), run])
  }
  return byKey
}

/**
 * A claim with its attempts. Each attempt made one run, so the last
 * `attempt` runs of the ticket are its attempts.
 */
export function toApiTicketClaim(
  claim: TicketClaim,
  runs: readonly TicketRun[] = [],
): ApiTicketClaim {
  const attempts = runs.slice(-claim.attempt)
  const first = claim.attempt - attempts.length + 1
  return {
    repository: claim.repository,
    issue: claim.issueNumber,
    state: claim.state,
    attempt: claim.attempt,
    runId: claim.runId,
    reason: claim.reason,
    prUrl: claim.prUrl,
    updatedAt: claim.updatedAt.toISOString(),
    attempts: attempts.map((run, index) => ({
      attempt: first + index,
      branch: ticketBranch(run.agentId, claim.issueNumber, first + index),
      run: {
        id: run.id,
        agentId: run.agentId,
        number: run.number,
        state: run.state,
        startedAt: run.startedAt?.toISOString() ?? null,
        endedAt: run.endedAt?.toISOString() ?? null,
      },
    })),
  }
}

function toApiTicketCard(card: TicketCard): ApiTicketCard {
  return {
    id: card.id,
    listId: card.listId,
    repository: card.repository,
    blocker: {
      repository: card.blocker.repository,
      number: card.blocker.number,
    },
    closeReason: card.closeReason,
    state: card.state,
    version: card.version,
    answer: card.answer,
    note: card.answerNote,
    answeredAt: card.answeredAt?.toISOString() ?? null,
    createdAt: card.createdAt.toISOString(),
    dependents: card.dependents,
  }
}

// The lists with the claim of each ticket. A claim is keyed by repository
// and issue, so a ticket shows its claim in each list that holds it.
async function withClaims(
  db: Db,
  lists: readonly TicketList[],
): Promise<ApiTicketList[]> {
  const repositories = [...new Set(lists.map((list) => list.repository))]
  const [claims, runs, released] = await Promise.all([
    listTicketClaims(db, repositories),
    runsByTicket(
      db,
      lists.flatMap((list) =>
        list.items.map((item) => ({
          repository: list.repository,
          issueNumber: item.issueNumber,
        })),
      ),
    ),
    releasedBlockers(
      db,
      lists.map((list) => list.id),
    ),
  ])
  const byKey = new Map(
    claims.map((claim) => [`${claim.repository}#${claim.issueNumber}`, claim]),
  )
  return lists.map((list) =>
    toApiTicketList(
      list,
      (number) => byKey.get(`${list.repository}#${number}`),
      (number) => runs.get(runKey(list.repository, number)),
      released.get(list.id),
    ),
  )
}

// The answer of a retry or a release, or its HttpError.
async function claimAnswer(
  db: Db,
  outcome: ClaimAnswerOutcome<object>,
): Promise<Response> {
  if (outcome.applied) {
    const { repository, issueNumber } = outcome.claim
    const runs = await runsByTicket(db, [{ repository, issueNumber }])
    const body: TicketClaimResponse = {
      claim: toApiTicketClaim(
        outcome.claim,
        runs.get(runKey(repository, issueNumber)),
      ),
    }
    return json(body)
  }
  throw new HttpError(
    outcome.reason === "not_found" ? 404 : 409,
    outcome.reason === "not_found" ? "not_found" : "conflict",
    outcome.message,
  )
}

export function toApiTicketList(
  list: TicketList,
  claimOf: (issueNumber: number) => TicketClaim | undefined = () => undefined,
  runsOf: (issueNumber: number) => TicketRun[] | undefined = () => undefined,
  released: ReadonlySet<string> = new Set(),
): ApiTicketList {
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
      summary: ticketSummary(item.body),
      blockers: item.blockedBy.map((blocker) => ({
        repository: blocker.repository,
        number: blocker.number,
        released: released.has(blocker.nodeId),
      })),
      cancelledAt: item.cancelledAt?.toISOString() ?? null,
      stoppedAt: item.stoppedAt?.toISOString() ?? null,
      stopReason: item.stopReason,
      claim: (() => {
        const claim = claimOf(item.issueNumber)
        return claim ? toApiTicketClaim(claim, runsOf(item.issueNumber)) : null
      })(),
    })),
  }
}

export function ticketRoutes(deps: {
  db: Db
  registry: Registry
  executor: Pick<Executor, "submitWith">
  /** The GitHub read. With none, the GitHub App is not set up. */
  ticketReader?: TicketReader
  channel?: NotificationChannel
  log?: (message: string) => void
}): Route[] {
  const log = deps.log ?? ((message: string) => console.warn(message))
  // Not awaited: a slow push service must not hold the answer, which stands.
  const push = (notice: Notification) => {
    deps.channel?.send(notice).catch((error: unknown) => {
      log(
        `The push "${notice.title}" failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    })
  }
  return [
    {
      method: "GET",
      path: "/api/ticket-lists",
      acceptsTicketToken: true,
      handler: async ({ url }) => {
        const state = url.searchParams.get("state")
        if (
          state !== null &&
          !(listStates as readonly string[]).includes(state)
        ) {
          throw new HttpError(
            400,
            "bad_request",
            `The state must be one of ${listStates.join(", ")}.`,
          )
        }
        const lists = await listTicketLists(deps.db, {
          state: (state ?? undefined) as TicketList["state"] | undefined,
        })
        const body: TicketListsResponse = {
          lists: await withClaims(deps.db, lists),
        }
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
            "The GitHub App is not set up, so the service cannot read the issues.",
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
        const [list] = await withClaims(deps.db, [result.list])
        if (!list) throw new Error("The list is gone.")
        const body: ProposeTicketListResponse = { list }
        return json(body, { status: 201 })
      },
    },
    {
      method: "POST",
      path: "/api/ticket-lists/:id/answer",
      acceptsTicketToken: true,
      handler: async ({ params, request }) => {
        const id = params.id ?? ""
        if (!uuidPattern.test(id)) {
          throw new HttpError(
            404,
            "not_found",
            `No ticket list with id "${id}".`,
          )
        }
        const answer = parseBody(answerBody, await readBody(request))
        if (answer.answer === "approve") {
          // The agent file can change between propose and answer. An approval
          // closes the open list, so a list that no agent can run must not.
          const repository = await ticketListRepository(deps.db, id)
          if (
            repository !== null &&
            !ticketAgentOf(deps.registry, repository)
          ) {
            throw new HttpError(
              409,
              "conflict",
              `No agent has a tickets trigger that names ${repository} now, so the list cannot run.`,
            )
          }
        }
        const result = await answerTicketList(deps.db, {
          listId: id,
          ...answer,
        })
        if (result.answered) {
          push(listAnswerNotice(result.list))
          const [list] = await withClaims(deps.db, [result.list])
          if (!list) throw new Error("The list is gone.")
          const body: AnswerTicketListResponse = { list }
          return json(body)
        }
        switch (result.reason) {
          case "invalid":
            throw new HttpError(400, "bad_request", result.message)
          case "not_found":
            throw new HttpError(
              404,
              "not_found",
              `No ticket list with id "${id}".`,
            )
          case "answered":
            throw new HttpError(
              409,
              "conflict",
              `The list is ${result.state} already, so it takes no answer.`,
            )
          case "changed":
            throw new HttpError(
              409,
              "conflict",
              `The list is at version ${result.version}, not ${answer.version}. Read it again before you answer.`,
            )
        }
      },
    },
    {
      method: "POST",
      path: "/api/ticket-claims/retry",
      handler: async ({ request }) => {
        const key = parseBody(claimBody, await readBody(request))
        const reader = deps.ticketReader
        if (reader === undefined) {
          throw new HttpError(
            503,
            "unavailable",
            "The GitHub App is not set up, so the service cannot check the ticket.",
          )
        }
        try {
          return await claimAnswer(
            deps.db,
            await retryTicket(
              { ...deps, reader },
              {
                repository: key.repository,
                issueNumber: key.issue,
                attempt: key.attempt,
              },
            ),
          )
        } catch (error) {
          if (error instanceof RetryReadError) {
            throw new HttpError(502, "unavailable", error.message)
          }
          throw error
        }
      },
    },
    {
      method: "POST",
      path: "/api/ticket-claims/release",
      handler: async ({ request }) => {
        const key = parseBody(claimBody, await readBody(request))
        return claimAnswer(
          deps.db,
          await releaseTicket(deps.db, {
            repository: key.repository,
            issueNumber: key.issue,
            attempt: key.attempt,
          }),
        )
      },
    },
    {
      method: "GET",
      path: "/api/ticket-cards",
      acceptsTicketToken: true,
      handler: async ({ url }) => {
        const state = url.searchParams.get("state")
        if (
          state !== null &&
          !(cardStates as readonly string[]).includes(state)
        ) {
          throw new HttpError(
            400,
            "bad_request",
            `The state must be one of ${cardStates.join(", ")}.`,
          )
        }
        const cards = await listTicketCards(deps.db, {
          state: (state ?? undefined) as TicketCard["state"] | undefined,
        })
        const body: TicketCardsResponse = { cards: cards.map(toApiTicketCard) }
        return json(body)
      },
    },
    {
      method: "POST",
      path: "/api/ticket-cards/:id/answer",
      acceptsTicketToken: true,
      handler: async ({ params, request }) => {
        const id = params.id ?? ""
        if (!uuidPattern.test(id)) {
          throw new HttpError(
            404,
            "not_found",
            `No ticket card with id "${id}".`,
          )
        }
        const answer = parseBody(cardAnswerBody, await readBody(request))
        const result = await answerTicketCard(deps.db, {
          cardId: id,
          ...answer,
        })
        if (result.answered) {
          push(cardAnswerNotice(result.card))
          const body: AnswerTicketCardResponse = {
            card: toApiTicketCard(result.card),
          }
          return json(body)
        }
        switch (result.reason) {
          case "not_found":
            throw new HttpError(
              404,
              "not_found",
              `No ticket card with id "${id}".`,
            )
          case "answered":
            throw new HttpError(
              409,
              "conflict",
              `The card is ${result.state} already, so it takes no answer.`,
            )
          case "changed":
            throw new HttpError(
              409,
              "conflict",
              `The card is at version ${result.version}, not ${answer.version}. Read it again before you answer.`,
            )
        }
      },
    },
  ]
}
