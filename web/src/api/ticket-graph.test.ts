import { describe, expect, test } from "bun:test"

import { columnCount, ticketGraph } from "./ticket-graph"
import { listModel } from "./tickets-view"

import type {
  ApiTicket,
  ApiTicketCard,
  ApiTicketClaim,
  ApiTicketList,
} from "@platform/http/api-types"

const now = Date.parse("2026-11-27T14:22:00Z")

function claim(
  issue: number,
  state: ApiTicketClaim["state"],
  over: Partial<ApiTicketClaim> = {},
): ApiTicketClaim {
  return {
    repository: "example/app",
    issue,
    state,
    attempt: 1,
    runId: `run-${issue}`,
    reason: null,
    prUrl: null,
    checks: null,
    updatedAt: "2026-11-27T14:00:00Z",
    attempts: [
      {
        attempt: 1,
        branch: `agent/builder/issue-${issue}-1`,
        run: {
          id: `run-${issue}`,
          agentId: "builder",
          number: 17,
          state: state === "running" ? "running" : "succeeded",
          model: null,
          effort: null,
          startedAt: "2026-11-27T14:10:00Z",
          endedAt: null,
        },
      },
    ],
    stepUp: null,
    failed: null,
    ...over,
  }
}

function ticket(
  number: number,
  blockers: number[] = [],
  over: Partial<ApiTicket> = {},
): ApiTicket {
  return {
    number,
    title: `Ticket ${number}`,
    summary: "",
    blockers: blockers.map((b) => ({
      repository: "example/app",
      number: b,
      released: false,
    })),
    cancelledAt: null,
    stoppedAt: null,
    stopReason: null,
    claim: null,
    pick: null,
    pausedAt: null,
    dispatch: { reason: null, checkedAt: "2026-11-27T14:00:00Z" },
    ...over,
  }
}

function card(blocker: number, dependents: number[]): ApiTicketCard {
  return {
    id: "card-1",
    listId: "list-1",
    repository: "example/app",
    blocker: { repository: "example/app", number: blocker },
    closeReason: "not_planned",
    state: "pending",
    version: 1,
    answer: null,
    note: null,
    answeredAt: null,
    createdAt: "2026-11-27T14:00:00Z",
    dependents,
  }
}

function graphOf(
  tickets: ApiTicket[],
  over: Partial<ApiTicketList> = {},
  cards: ApiTicketCard[] = [],
) {
  const list: ApiTicketList = {
    id: "list-1",
    repository: "example/app",
    agentId: "builder",
    specIssue: 1,
    proposedBy: "owner",
    state: "approved",
    version: 1,
    note: null,
    answeredAt: "2026-11-27T13:00:00Z",
    createdAt: "2026-11-27T12:00:00Z",
    closedAt: null,
    specClose: null,
    tickets,
    ...over,
  }
  return ticketGraph(listModel(list, cards, null, now))
}

const shape = (graph: ReturnType<typeof graphOf>) =>
  graph.columns.map((column) => column.map((node) => node.n))

describe("ticketGraph", () => {
  // Bug of 2026-12-11: the card said ready for tickets that the dispatcher
  // held back, so the owner saw no reason why nothing ran. The node shows
  // the reason of the dispatcher, and only its ready is ready.
  test("a ticket is ready only when the dispatcher found it ready", () => {
    const graph = graphOf([
      ticket(1, [], {
        dispatch: {
          reason: "The issue is closed.",
          checkedAt: "2026-11-27T14:20:00Z",
        },
      }),
      ticket(2, [], { dispatch: null }),
      ticket(3, [], { pausedAt: "2026-11-27T14:10:00Z" }),
      ticket(4),
    ])
    const nodes = new Map(graph.columns.flat().map((node) => [node.n, node]))
    expect(nodes.get(1)?.mark).toBe("blocked")
    expect(nodes.get(1)?.detail).toBe("Waiting: The issue is closed")
    expect(nodes.get(2)?.mark).toBe("blocked")
    expect(nodes.get(3)?.note).toBe("paused")
    expect(nodes.get(4)?.mark).toBe("ready")
    // Each ticket with no claim opens its strip, with Pause or Resume.
    expect(nodes.get(3)?.item).toBe("ticket:3")
  })

  test("each ticket of a list that waits for an answer opens the approval", () => {
    const graph = graphOf([ticket(1), ticket(2, [1])], {
      state: "pending",
      answeredAt: null,
    })
    expect(shape(graph)).toEqual([[1], [2]])
    expect(graph.columns.flat().map((node) => node.item)).toEqual([
      "approval",
      "approval",
    ])
  })

  test("a blocker question opens from a ticket that waits when its blocker left the graph", () => {
    const tickets = [
      ticket(1, [], { claim: claim(1, "done") }),
      ticket(2, [1], { claim: claim(2, "needs_human") }),
      ticket(3, [7]),
    ]
    const graph = graphOf(tickets, {}, [card(7, [3])])
    const items = new Map(
      graph.columns.flat().map((node) => [node.n, node.item]),
    )
    expect(items.get(2)).toBe("review:2")
    expect(items.get(3)).toBe("question:card-1")
    expect(graph.loose).toEqual([])
    // The only ticket that waits has its review, so the question has no node.
    expect(graphOf(tickets, {}, [card(7, [2])]).loose).toEqual(["card-1"])
  })

  test("a ticket whose blocker is done starts in the first column", () => {
    const graph = graphOf([
      ticket(1, [], { claim: claim(1, "done") }),
      ticket(2, [1], { claim: claim(2, "running") }),
      ticket(3, [2]),
    ])
    expect(shape(graph)).toEqual([[2], [3]])
    expect(graph.edges).toEqual([[2, 3]])
    expect(graph.columns[0]?.[0]).toMatchObject({
      mark: "running",
      note: "",
      run: { number: 17, agentId: "builder" },
      link: { runId: "run-2" },
    })
    expect(graph.columns[1]?.[0]).toMatchObject({
      mark: "blocked",
      note: "after #2",
    })
  })

  test("a claimed ticket whose run waits in the run queue is queued, not running", () => {
    const queued = claim(1, "running")
    const attempt = queued.attempts[0]
    if (!attempt) throw new Error("the claim has no attempt")
    attempt.run = { ...attempt.run, state: "queued", startedAt: null }
    const graph = graphOf([ticket(1, [], { claim: queued })])
    expect(graph.columns[0]?.[0]).toMatchObject({
      mark: "queued",
      note: "queued",
    })
  })

  test("a ticket sits after its last blocker, and an implied edge is left out", () => {
    // 3 waits on 1 and 2, and 2 waits on 1: the edge from 1 to 3 says nothing new.
    const graph = graphOf([ticket(1), ticket(2, [1]), ticket(3, [1, 2])])
    expect(shape(graph)).toEqual([[1], [2], [3]])
    expect(graph.edges).toEqual([
      [1, 2],
      [2, 3],
    ])
    // The note still names each open blocker.
    expect(graph.columns[2]?.[0]?.note).toBe("after #1, #2")
  })

  test("a ticket that left the list is not a node", () => {
    const graph = graphOf([
      ticket(1, [], { cancelledAt: "2026-11-27T13:30:00Z" }),
      ticket(2, [], { claim: claim(2, "released") }),
      ticket(3, [], { claim: claim(3, "needs_human") }),
    ])
    expect(shape(graph)).toEqual([[3]])
    expect(graph.columns[0]?.[0]).toMatchObject({
      mark: "attn",
      note: "needs you",
    })
  })

  // The bug: the approval of a new list of a spec closes the old one, so a
  // ticket that needs review showed under both lists, counted twice.
  test("a closed list has no node and no question, as its open tickets show under the new list", () => {
    const graph = graphOf(
      [
        ticket(1, [], { claim: claim(1, "done") }),
        ticket(2, [], { claim: claim(2, "needs_human") }),
        ticket(3, [1]),
      ],
      { state: "closed", closedAt: "2026-11-27T14:00:00Z" },
      [card(1, [3])],
    )
    expect(graph.columns).toEqual([])
    expect(graph.loose).toEqual([])
  })
})

describe("columnCount", () => {
  test("a short graph takes one column per depth, so its nodes fill the width", () => {
    expect(columnCount(932, 1)).toEqual({ columns: 1, wrapped: false })
    expect(columnCount(932, 2)).toEqual({ columns: 2, wrapped: false })
  })

  test("a chain that would need nodes under the minimum wraps", () => {
    // Four nodes of 170 and three gaps of 48 need 824.
    expect(columnCount(824, 4)).toEqual({ columns: 4, wrapped: false })
    expect(columnCount(823, 4)).toEqual({ columns: 3, wrapped: true })
  })

  test("a narrow pane keeps one column", () => {
    expect(columnCount(120, 3)).toEqual({ columns: 1, wrapped: true })
  })
})
