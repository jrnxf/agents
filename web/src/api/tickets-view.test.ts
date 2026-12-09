import { expect, test } from "bun:test"

import { treeRows, type Status } from "./tickets-view"

const status = (kind: Status["kind"]): Status => ({ kind, word: kind })

// A ticket that waits for the owner's answer reads at the top of its list,
// above a running one. A dependent stays under its blocker.
test("tickets that need the owner come first, then running, then list order", () => {
  const blockers: Record<number, number[]> = { 4: [3] }
  const rows = treeRows([1, 2, 3, 4], (n) => blockers[n] ?? [], {
    1: status("ready"),
    2: status("running"),
    3: status("done"),
    4: status("asking"),
  })
  expect(rows.map((r) => [r.n, r.depth])).toEqual([
    [3, 0],
    [4, 1],
    [2, 0],
    [1, 0],
  ])
})
