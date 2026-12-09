import { describe, expect, test } from "bun:test"

import { openLinks, type ListModel, type Status } from "./tickets-view"

import type { ApiTicket } from "@platform/http/api-types"

// Ticket 1 blocks 2. Ticket 2 blocks 3. Only the statuses differ per test.
const edges: Record<number, number[]> = { 1: [], 2: [1], 3: [2] }

function model(done: number[]) {
  const statuses: Record<number, Status> = {}
  for (const n of [1, 2, 3]) {
    statuses[n] = done.includes(n)
      ? { kind: "done", word: "Done" }
      : { kind: "running", word: "Running" }
  }
  return {
    statuses,
    ticket: (n: number) => ({ number: n }) as ApiTicket,
    blockersIn: (n: number) => edges[n] ?? [],
    blocksOf: (n: number) =>
      Object.keys(edges)
        .map(Number)
        .filter((m) => edges[m]?.includes(n)),
  } satisfies Pick<ListModel, "blockersIn" | "blocksOf" | "statuses" | "ticket">
}

describe("openLinks", () => {
  test("a done ticket shows no waits-on or blocks chip", () => {
    const m = model([2])
    expect(openLinks(m, m.ticket(2), 0)).toEqual({ blocks: [], blockers: 0 })
  })

  test("a running ticket whose blocker is done does not wait on it", () => {
    const m = model([1])
    expect(openLinks(m, m.ticket(2), 0)).toEqual({ blocks: [3], blockers: 0 })
  })

  test("a blocker outside the list still counts as open", () => {
    const m = model([1])
    expect(openLinks(m, m.ticket(2), 1).blockers).toBe(1)
  })
})
