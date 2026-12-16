import { expect, test } from "bun:test"

import {
  defaultNeedsYouDisplay,
  needsYouView,
  type NeedsYouEntry,
} from "./sidebar-view"

const failure = (key: string, branch: string, minute: number) =>
  ({
    key,
    agent: "ci-fixer",
    need: {
      kind: "failed",
      since: new Date(Date.UTC(2026, 11, 16, 12, minute)).toISOString(),
    },
    where: {
      kind: "repository",
      repository: "acme/shop",
      branch,
      pullRequest: null,
    },
  }) satisfies NeedsYouEntry

test("two failures on different branches stack into one row", () => {
  const view = needsYouView(
    [
      failure("a", "main", 1),
      failure("b", "main", 2),
      failure("c", "fix-cart", 3),
      failure("d", "main", 4),
    ],
    defaultNeedsYouDisplay,
    false,
  )
  // The three failures on main are one row, led by the newest. The failure
  // on the other branch keeps its own row.
  expect(
    view.shown.map((row) => row.entries.map((entry) => entry.key)),
  ).toEqual([["d", "b", "a"], ["c"]])
})
