import { expect, test } from "bun:test"

import { groupByPlace, moveGroup, orderGroups } from "./groups"
import { summary } from "./summaries.fixtures"

import type { ListThread } from "./join"

/** The groups of one thread for each repository, newest first. */
function groups(...repositories: string[]) {
  const threads: ListThread[] = repositories.map((repository) => ({
    source: "runner",
    sourceKind: "runner",
    place: "mac",
    summary: summary({ place: { repository } }),
  }))
  return groupByPlace(threads)
}

const keys = (list: readonly { key: string }[]) => list.map((g) => g.key)

// Bug: a new repository lands under the groups that the owner sorted, out
// of sight, and a repository that left leaves a hole in the order.
test("a new repository enters at the top, and one that left leaves no hole", () => {
  const order = ["example/b", "example/gone", "example/a"]
  expect(
    keys(orderGroups(groups("example/a", "example/new", "example/b"), order)),
  ).toEqual(["example/new", "example/b", "example/a"])
})

// Bug: a move while the "Needs you" filter hides a repository drops that
// repository's place, so it jumps when the filter turns off.
test("a move keeps the place of a group that does not show", () => {
  const order = ["example/a", "example/hidden", "example/b", "example/c"]
  const shown = ["example/a", "example/b", "example/c"]
  const next = moveGroup(order, shown, "example/c", 0)
  expect(next).toEqual([
    "example/c",
    "example/hidden",
    "example/a",
    "example/b",
  ])
  expect(
    keys(orderGroups(groups("example/a", "example/b", "example/c"), next)),
  ).toEqual(["example/c", "example/a", "example/b"])
})
